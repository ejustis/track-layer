import { describe, it, expect } from 'vitest';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { worldPieces } from '../src/track/layout';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import { fitTerrain, levelsFor, insideBridge } from '../src/terrain/fit';
import { flatFit } from './helpers';
import { riverProfile } from '../src/scenery/flatten';
import { newArea, Area } from '../src/scenery/areas';

const N = getCatalog('N');

/** A straight run of track along y = 250, from x = 50 to x = 50 + 4 × 248. */
function straight() {
  const moves = Array.from({ length: 3 }, () => ({ piece: 'S248', mirror: false }));
  return { pieces: buildChain(N, { x: 50, y: 250, h: 0 }, moves).pieces };
}

/** Ground sloping down from north (y = 500) to south, 30 mm to 14 mm. */
function slope() {
  const g = makeGrid(900, 500, 2, 0, 0, 0);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 14 + (16 * j * g.cell) / 500;
  return g;
}

const river = (): Area => newArea('r', 'river', [[400, 480], [420, 250], [400, 20]], 160, 1);

describe('rivers', () => {
  it('run downhill from the higher end, whichever way they were drawn', () => {
    const g = slope();
    for (const a of [river(), { ...river(), pts: [...river().pts].reverse() }]) {
      const prof = riverProfile(g, a, 2);
      const z = prof.downstream === 1 ? prof.z : [...prof.z].reverse();
      for (let k = 1; k < z.length; k++) expect(z[k]).toBeLessThanOrEqual(z[k - 1] + 1e-9);
      expect(z[0]).toBeLessThan(30);
    }
  });
  it('carve through a rise instead of climbing it', () => {
    const g = slope();
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) if (Math.abs(j * g.cell - 250) < 40) g.h[j * g.nx + i] += 20;
    const prof = riverProfile(g, river(), 2);
    const mid = prof.z[Math.floor(prof.z.length / 2)];
    expect(mid).toBeLessThan(sample(g, 420, 250) - 20);
  });
});

describe('bridges', () => {
  it('track over a river becomes a bridge with the water below the deck', () => {
    const fp = flatFit(N), lv = levelsFor(N, fp);
    const out = fitTerrain(N, slope(), worldPieces(N, straight()), fp, [], [river()]);
    expect(out.bridges.length).toBe(1);
    const b = out.bridges[0];
    expect(b.water).toBe(true);
    expect(b.length).toBeGreaterThan(30);
    expect(b.length).toBeLessThan(200);
    expect(out.samples.some((s) => s.kind === 'bridge')).toBe(true);
    // under the deck, ground and water stay below the clearance line
    for (let x = 400; x <= 430; x += 2) expect(sample(out.grid, x, 250)).toBeLessThanOrEqual(lv.underDeck + 0.05);
    // away from the river the track is on its formation
    expect(sample(out.grid, 150, 250)).toBeCloseTo(lv.formation, 1);
    // deck lines extend past the span onto the ground at each end
    const deckLen = b.deck.reduce((s, l) => s + l.slice(1).reduce((t, q, i) => t + Math.hypot(q[0] - l[i][0], q[1] - l[i][1]), 0), 0);
    expect(deckLen).toBeGreaterThan(b.length + 10);
  });
  it('a bridge object makes a bridge over dry ground and cuts a gully under it', () => {
    const fp = flatFit(N), lv = levelsFor(N, fp);
    const g = makeGrid(900, 500, 2, 0, 0, 20);
    const br = { id: 'b', x: 400, y: 250, rot: 0, length: 300, width: 60 };
    const out = fitTerrain(N, g, worldPieces(N, straight()), fp, [], [], [br]);
    expect(out.bridges.length).toBe(1);
    expect(out.bridges[0].water).toBe(false);
    expect(out.bridges[0].piers.length).toBeGreaterThan(0); // 300 mm is longer than the N span
    expect(insideBridge(br, 400, 250)).toBeLessThan(1);
    expect(sample(out.grid, 400, 250)).toBeLessThanOrEqual(lv.underDeck + 0.05);
    expect(sample(out.grid, 120, 250)).toBeCloseTo(lv.formation, 1);
  });
  it('forced open cut keeps the track on an embankment over the river', () => {
    const fp = flatFit(N);
    const lay = straight();
    for (const p of lay.pieces) p.section = 'cut';
    const out = fitTerrain(N, slope(), worldPieces(N, lay), fp, [], [river()]);
    expect(out.bridges.length).toBe(0);
  });
});

describe('bridge build', () => {
  it('prints a deck for each span, splits long decks over piers, and stays watertight', async () => {
    const { getManifold } = await import('../src/geometry/manifold');
    const { buildParts } = await import('../src/pipeline/build');
    const { parametricBoard } = await import('../src/board/board');
    const { defaultProject } = await import('../src/project/defaults');
    const { manifoldFromTriMesh } = await import('../src/geometry/mesh');
    const wasm = await getManifold();
    const p = defaultProject('N');
    p.print.cell = 2;
    const out = await buildParts(wasm, {
      scale: 'N', layout: straight(), board: parametricBoard({ width: 900, length: 500, corners: [] }).rings, boardHoles: [],
      terrain: slope(), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids,
      areas: [river()], bridges: [{ id: 'b', x: 700, y: 250, rot: 0, length: 220, width: 60 }], models: [], meshes: {},
    });
    expect(out.fit.bridges.length).toBe(2);
    const decks = out.parts.filter((x) => x.kind === 'bridge');
    expect(decks.length).toBeGreaterThanOrEqual(3); // one over the river, the long one split over a pier
    for (const part of out.parts) {
      const m = manifoldFromTriMesh(wasm, part.mesh).manifold;
      expect(m.status()).toBe('NoError');
      expect(m.volume()).toBeGreaterThan(0);
    }
    for (const d of decks) expect(d.fits).toBe(true);
    console.log(decks.map((d) => `${d.name} ${JSON.stringify(d.world)} ${d.size.map((v) => v.toFixed(0)).join('x')} ${d.notes.join('; ')}`).join('\n'));
    console.log(out.warnings.join('\n'));
  }, 60000);
});

describe('mountain lift', () => {
  it('never falls below what is needed and fades out smoothly', async () => {
    const { smoothLift } = await import('../src/terrain/fit');
    const nx = 120, ny = 100, need = new Float32Array(nx * ny);
    // a jagged need: random spikes in a blob
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let j = 30; j < 70; j++) for (let i = 30; i < 90; i++) need[j * nx + i] = 20 + 10 * rnd();
    const w = { i0: 0, i1: nx - 1, j0: 0, j1: ny - 1 };
    const out = smoothLift(need, nx, w, 5);
    for (let k = 0; k < need.length; k++) expect(out[k]).toBeGreaterThanOrEqual(need[k] - 1e-4);
    // far from the blob it is zero; steps between neighbours stay small (no crease)
    expect(out[5 * nx + 5]).toBe(0);
    let step = 0;
    for (let j = 0; j < ny; j++) for (let i = 1; i < nx; i++) step = Math.max(step, Math.abs(out[j * nx + i] - out[j * nx + i - 1]));
    expect(step).toBeLessThan(8);
  });
});

describe('waterfalls', () => {
  /** Gentle slope south with a 20 mm cliff across y = 250 (a 40 mm wide step). */
  const cliff = () => {
    const g = makeGrid(900, 500, 2, 0, 0, 0);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
      const y = j * g.cell;
      g.h[j * g.nx + i] = 14 + y * 0.01 + 20 * Math.min(1, Math.max(0, (y - 230) / 40));
    }
    return g;
  };
  it('turn a cliff into one waterfall, with the water still running downhill', () => {
    const prof = riverProfile(cliff(), river(), 2);
    expect(prof.falls.length).toBe(1);
    const f = prof.falls[0];
    expect(f.top - f.bottom).toBeGreaterThan(15);
    expect(f.at[1]).toBeGreaterThan(255); // the lip is at the top of the cliff
    const z = prof.downstream === 1 ? prof.z : [...prof.z].reverse();
    for (let k = 1; k < z.length; k++) expect(z[k]).toBeLessThanOrEqual(z[k - 1] + 1e-9);
    // below the lip the water is already at the foot level (a gorge, not a ramp)
    const k = prof.s.findIndex((s) => s > f.s + 20);
    expect(prof.z[k]).toBeCloseTo(f.bottom, 1);
  });
  it('set the fall face back into the cliff by the river\'s inset, for a model or resin', async () => {
    const { applyAreas, waterLevels } = await import('../src/scenery/flatten');
    const r = { ...river(), inset: 12, erosion: false }; // (no texture: measuring the slot's shape)
    const f = waterLevels(cliff(), [r], 160, 2).rivers.get('r')!.falls[0];
    const out = applyAreas(cliff(), [r], 30);
    const dish = 12 - 1.5; // the bed is the inset below the banks, the water 1.5 mm below them
    // the river runs south (downhill): upstream of the lip is north (larger y)
    const atY = (dy: number) => sample(out, f.at[0], f.at[1] + dy);
    expect(atY(6)).toBeCloseTo(f.bottom - dish, 0); // inside the slot: down at the pool's bed
    expect(atY(20)).toBeGreaterThan(f.top - dish - 1); // beyond it: the river above the falls
    // with no inset the face stays at the (horseshoe) lip: past its deepest set-back it's the river above the falls
    const flat = applyAreas(cliff(), [{ ...river(), inset: 0 }], 30);
    expect(sample(flat, f.at[0], f.at[1] + 12)).toBeGreaterThan(f.top - 1);
  });
  it('look natural: a horseshoe lip, a steep tiered face and a plunge pool', async () => {
    const { applyAreas, waterLevels, fallShape } = await import('../src/scenery/flatten');
    const r = { ...river(), inset: 0, erosion: false };
    const f = waterLevels(cliff(), [r], 160, 2).rivers.get('r')!.falls[0];
    const half = 15, fs = fallShape(f, half);
    // eroded back furthest in the middle; the same lip every time
    expect(fs.back(0)).toBeGreaterThan(fs.back(0.95));
    expect(fs.back(0.3)).toBe(fallShape(f, half).back(0.3));
    // a steep face, not a wall: it takes a run, and drops all the way over it, never climbing
    expect(fs.run).toBeGreaterThan(1);
    let prev = 0;
    for (let t = 0; t <= 1.0001; t += 0.02) { const v = fs.face(t); expect(v).toBeGreaterThanOrEqual(prev - 1e-9); prev = v; }
    expect(fs.face(1)).toBeCloseTo(1, 6);
    // a 20 mm fall drops in tiers: somewhere on the face a shelf (no drop over a stretch)
    let shelf = false;
    for (let t = 0.05; t < 0.95; t += 0.01) if (fs.face(t + 0.01) - fs.face(t) < 1e-9) shelf = true;
    expect(shelf).toBe(true);
    // in the ground: partway down the face there are heights between the top and the foot
    const out = applyAreas(cliff(), [r], 30);
    let mid = 0;
    for (let dy = -fs.run - 2; dy <= fs.maxBack + 2; dy += 0.5) { const h = sample(out, f.at[0], f.at[1] + dy); if (h > f.bottom + 2 && h < f.top - 2) mid++; }
    expect(mid).toBeGreaterThan(1);
    // the plunge pool: the bed just below the face is lower than the bed further downstream
    // (measured from the foot of the face in the middle of the river, which is set back by the horseshoe)
    const below = (d: number) => sample(out, f.at[0], f.at[1] - (fs.run - fs.back(0)) - d);
    expect(below(fs.poolLen * 0.2)).toBeLessThan(below(fs.poolLen + 15) - 1);
  });
  it('leave gentle rivers alone and can be turned off', () => {
    expect(riverProfile(slope(), river(), 2).falls.length).toBe(0);
    expect(riverProfile(cliff(), { ...river(), falls: false }, 2).falls.length).toBe(0);
  });
});

describe('rivers and lakes', () => {
  it('ease down into a lake and meet it at its level, with no step at the shore', async () => {
    const { applyAreas, waterLevels } = await import('../src/scenery/flatten');
    // steeper slope than slope(): the pond's level sits well below where the river would be
    const g = makeGrid(900, 500, 2, 0, 0, 0);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 14 + (30 * j * g.cell) / 500;
    const pond = { ...newArea('p', 'water', [[330, 20], [490, 20], [490, 140], [330, 140]], 160, 1), erosion: false };
    const r = { ...newArea('r', 'river', [[400, 480], [410, 300], [410, 100]], 160, 1), erosion: false };
    const w = waterLevels(g, [r, pond], 160, 2);
    const lake = w.lakes[0], prof = w.rivers.get('r')!;
    // inside the pond the river is at the pond's level
    expect(prof.z.some((v) => v === lake.level)).toBe(true);
    // the approach never steeper than the ease grade (8%) over the last 100 mm before the shore
    const z = prof.downstream === 1 ? prof.z : [...prof.z].reverse(), s = prof.s;
    const entry = z.findIndex((v) => Math.abs(v - lake.level) < 1e-6);
    for (let k = Math.max(1, entry - 50); k <= entry; k++) expect((z[k - 1] - z[k]) / (s[k] - s[k - 1])).toBeLessThanOrEqual(0.08 + 1e-6);
    // in the levelled ground, walking down the river across the shore line there's no step
    const out = applyAreas(g, [r, pond], 30, 160, 40);
    let worst = 0;
    for (let y = 120; y <= 160; y += 1) worst = Math.max(worst, Math.abs(sample(out, 410, y + 1) - sample(out, 410, y)));
    expect(worst).toBeLessThan(0.6);
  });
});

describe('streams joining rivers', () => {
  /** A main river down the slope, a pond to its west, and a short stream from the pond to the river. */
  const setup = (mouth?: 'falls') => {
    const g = makeGrid(900, 500, 2, 0, 0, 0);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 14 + (30 * j * g.cell) / 500 + Math.abs(i * g.cell - 600) * 0.05;
    const main = newArea('m', 'river', [[600, 490], [600, 10]], 160, 1);
    const pond = newArea('p', 'water', [[380, 300], [480, 300], [480, 380], [380, 380]], 160, 1);
    const stream: Area = { ...newArea('s', 'river', [[470, 340], [600, 340]], 160, 1), mouth };
    return { g, areas: [stream, pond, main] };
  };
  it('meets the river at its surface and grades evenly from the pond to it', async () => {
    const { waterLevels } = await import('../src/scenery/flatten');
    const { g, areas } = setup();
    const w = waterLevels(g, areas, 160, 2);
    const m = w.rivers.get('m')!, st = w.rivers.get('s')!, pond = w.lakes[0];
    expect(st.downstream).toBe(1); // from the pond to the river, though it was drawn either way
    const mainAt = m.z[m.s.findIndex((s) => s >= 490 - 340)];
    expect(st.z[st.z.length - 1]).toBeCloseTo(mainAt, 1);
    expect(st.z[0]).toBeCloseTo(pond.level, 1);
    // an even grade between the shore of the pond and the river's edge
    const mid = st.z.filter((_, k) => st.s[k] > 30 && st.s[k] < 100);
    const steps = mid.slice(1).map((v, k) => mid[k] - v);
    for (const d of steps) expect(Math.abs(d - steps[0])).toBeLessThan(0.05);
  });
  it('with a waterfall mouth, holds the pond level and falls in at the river', async () => {
    const { waterLevels } = await import('../src/scenery/flatten');
    const { g, areas } = setup('falls');
    const st = waterLevels(g, areas, 160, 2).rivers.get('s')!;
    expect(st.falls.length).toBe(1);
    expect(st.falls[0].top - st.falls[0].bottom).toBeGreaterThan(3);
    expect(st.z[Math.floor(st.z.length / 2)]).toBeCloseTo(st.z[0], 3);
  });
});

describe('inset', () => {
  it('sinks a road evenly with straight sides, leaving its banks where they were', async () => {
    const { applyAreas } = await import('../src/scenery/flatten');
    const g = makeGrid(600, 300, 1, 0, 0, 20);
    const road = newArea('r', 'road', [[50, 150], [550, 150]], 160, 1, 2);
    const flat = applyAreas(g, [road], 30), sunk = applyAreas(g, [{ ...road, inset: 4 }], 30);
    for (const y of [140, 150, 160]) expect(sample(sunk, 300, y)).toBeCloseTo(sample(flat, 300, y) - 4, 3);
    expect(sample(sunk, 300, 150 + 45 / 2 + 5)).toBeCloseTo(sample(flat, 300, 150 + 45 / 2 + 5), 3); // outside: unchanged
  });
  it('dishes a pond bed: deepest in the middle, at the water surface at the edge', async () => {
    const { applyAreas, plotLevel } = await import('../src/scenery/flatten');
    const g = makeGrid(600, 400, 1, 0, 0, 30);
    const pond = { ...newArea('p', 'water', [[200, 100], [400, 100], [400, 300], [200, 300]], 160, 1), curve: undefined };
    const level = plotLevel(g, pond);
    const out = applyAreas(g, [{ ...pond, inset: 12 }], 30);
    expect(sample(out, 300, 200)).toBeCloseTo(30 - 12, 0); // middle: 12 mm below the banks
    expect(sample(out, 201, 200)).toBeGreaterThan(level - 1); // edge: about the water surface
    expect(sample(out, 250, 200)).toBeGreaterThan(sample(out, 300, 200)); // shallower towards the edge
    expect(sample(out, 250, 200)).toBeLessThan(sample(out, 210, 200));
  });
  it('dishes a river bed across its width', async () => {
    const { applyAreas, waterLevels } = await import('../src/scenery/flatten');
    const g = makeGrid(600, 300, 1, 0, 0, 30);
    const r = { ...newArea('r', 'river', [[300, 290], [300, 10]], 160, 1), inset: 10, erosion: false };
    const z = waterLevels(g, [r], 160, 1).rivers.get('r')!.z[140];
    const out = applyAreas(g, [r], 30);
    expect(sample(out, 300, 150)).toBeCloseTo(z - (10 - 1.5), 1); // middle: the inset below the banks (the water 1.5 mm below them)
    expect(sample(out, 314, 150)).toBeGreaterThan(sample(out, 305, 150));
  });
});

describe('default inset', () => {
  it('insets water by a fifth of its width, capped shallow for an epoxy pour; roads not at all', async () => {
    const { insetOf } = await import('../src/scenery/areas');
    expect(insetOf({ ...newArea('r', 'river', [[0, 0], [100, 0]], 160, 1), width: 26 })).toBeCloseTo(5.2, 1);
    expect(insetOf({ ...newArea('r', 'river', [[0, 0], [100, 0]], 160, 1), width: 34 })).toBe(6); // capped
    expect(insetOf({ ...newArea('p', 'water', [[0, 0], [20, 0], [20, 20], [0, 20]], 160, 1), curve: undefined })).toBeCloseTo(4, 0); // 20 mm across
    expect(insetOf({ ...newArea('p', 'water', [[0, 0], [400, 0], [400, 300], [0, 300]], 160, 1), curve: undefined })).toBe(6); // capped
    // HO: the cap scales
    expect(insetOf({ ...newArea('p', 'water', [[0, 0], [400, 0], [400, 300], [0, 300]], 87, 1), curve: undefined }, 87)).toBeCloseTo(11, 0);
    expect(insetOf(newArea('x', 'road', [[0, 0], [100, 0]], 160, 1))).toBe(0);
  });
});

describe('road bridges', () => {
  const roadAcross = () => newArea('rd', 'road', [[100, 150], [750, 150]], 160, 1, 1);
  it('carry a road over a river, with water and ground kept clear under the deck', async () => {
    const { applyAreas, roadBridgeDefaults } = await import('../src/scenery/flatten');
    const out: import('../src/scenery/flatten').RoadBridge[] = [];
    const g = applyAreas(slope(), [roadAcross(), river()], 30, 160, 40, undefined, undefined, undefined, undefined, undefined, { bridgesOut: out });
    expect(out.length).toBe(1);
    const rb = out[0], bs = roadBridgeDefaults(160);
    expect(rb.s1 - rb.s0).toBeGreaterThan(30);
    // where the river is (x ≈ 418 at y = 150), the ground under the road is below the deck by the clearance
    const deckBottom = Math.min(...rb.top) - bs.deck;
    expect(sample(g, 418, 150)).toBeLessThanOrEqual(deckBottom - bs.clearance + 0.05);
    // well away from the river the road is laid as usual, at its own level
    const k = rb.line.length - 1;
    expect(Math.abs(sample(g, 700, 150) - rb.top[k])).toBeLessThan(3);
  });
  it('prints a deck for the road bridge that stays watertight', async () => {
    const { getManifold } = await import('../src/geometry/manifold');
    const { buildParts } = await import('../src/pipeline/build');
    const { parametricBoard } = await import('../src/board/board');
    const { defaultProject } = await import('../src/project/defaults');
    const { manifoldFromTriMesh } = await import('../src/geometry/mesh');
    const wasm = await getManifold();
    const p = defaultProject('N');
    p.print.cell = 2;
    const out = await buildParts(wasm, {
      scale: 'N', layout: { pieces: [] }, board: parametricBoard({ width: 900, length: 500, corners: [] }).rings, boardHoles: [],
      terrain: slope(), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids,
      areas: [roadAcross(), river()], models: [], meshes: {},
    });
    expect(out.fit.roadBridges.length).toBe(1);
    const decks = out.parts.filter((x) => x.name.startsWith('road-bridge'));
    expect(decks.length).toBe(1);
    for (const part of out.parts) {
      const m = manifoldFromTriMesh(wasm, part.mesh).manifold;
      expect(m.status()).toBe('NoError');
    }
    console.log(decks.map((d) => `${d.name} ${d.size.map((v) => v.toFixed(0)).join('x')} ${d.notes.join('; ')}`).join('\n'));
  }, 60000);
});

describe('long road bridges', () => {
  it('stand on piers, with the deck split over each one', async () => {
    const { getManifold } = await import('../src/geometry/manifold');
    const { buildParts } = await import('../src/pipeline/build');
    const { parametricBoard } = await import('../src/board/board');
    const { defaultProject } = await import('../src/project/defaults');
    const { manifoldFromTriMesh } = await import('../src/geometry/mesh');
    const wasm = await getManifold();
    const p = defaultProject('N');
    p.print.cell = 2;
    const lake = { ...newArea('l', 'water', [[300, 60], [520, 60], [520, 240], [300, 240]], 160, 1), curve: undefined };
    const road = newArea('rd', 'road', [[100, 150], [750, 150]], 160, 1, 1);
    const out = await buildParts(wasm, {
      scale: 'N', layout: { pieces: [] }, board: parametricBoard({ width: 900, length: 500, corners: [] }).rings, boardHoles: [],
      terrain: slope(), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids,
      areas: [road, lake], models: [], meshes: {},
    });
    const rb = out.fit.roadBridges[0];
    expect(rb.piers.length).toBeGreaterThanOrEqual(1);
    for (const q of rb.piers) expect(q.x).toBeGreaterThan(300), expect(q.x).toBeLessThan(520);
    const decks = out.parts.filter((x) => x.name.startsWith('road-bridge'));
    expect(decks.length).toBe(rb.piers.length + 1);
    for (const d of decks) expect(d.fits).toBe(true);
    for (const part of out.parts) expect(manifoldFromTriMesh(wasm, part.mesh).manifold.status()).toBe('NoError');
    console.log(decks.map((d) => `${d.name} ${d.size.map((v) => v.toFixed(0)).join('x')}`).join(' | '));
  }, 60000);
});

describe('bed shape and erosion', () => {
  it('has a shallow shelf by the bank, then a drop-off into the deep middle', async () => {
    const { bedProfile, BED_SHELF_WIDTH, BED_SHELF_DEPTH } = await import('../src/scenery/areas');
    expect(bedProfile(0)).toBe(0);
    expect(bedProfile(BED_SHELF_WIDTH)).toBeCloseTo(BED_SHELF_DEPTH, 5);
    expect(bedProfile(1)).toBeCloseTo(1, 5);
    const slope = (u: number) => (bedProfile(u + 0.01) - bedProfile(u)) / 0.01;
    expect(slope(BED_SHELF_WIDTH + 0.01)).toBeGreaterThan(3 * slope(BED_SHELF_WIDTH * 0.6)); // the drop-off is much steeper than the shelf
    for (let u = 0; u < 1; u += 0.05) expect(bedProfile(u + 0.05)).toBeGreaterThanOrEqual(bedProfile(u)); // always deeper towards the middle
  });
  it('textures the bed for erosion, below the water and the same every time', async () => {
    const { applyAreas, waterLevels } = await import('../src/scenery/flatten');
    const g = makeGrid(600, 300, 1, 0, 0, 30);
    const r = { ...newArea('r', 'river', [[300, 290], [300, 10]], 160, 1), inset: 12 };
    const z = waterLevels(g, [r], 160, 1).rivers.get('r')!.z[140];
    const plain = applyAreas(g, [{ ...r, erosion: false }], 30), a = applyAreas(g, [r], 30), b = applyAreas(g, [r], 30); // (on by default)
    let diff = 0;
    for (let y = 60; y <= 240; y += 2) for (let x = 290; x <= 310; x += 2) {
      expect(sample(a, x, y)).toBeLessThanOrEqual(z - 0.19);
      expect(sample(a, x, y)).toBe(sample(b, x, y));
      diff = Math.max(diff, Math.abs(sample(a, x, y) - sample(plain, x, y)));
    }
    expect(diff).toBeGreaterThan(0.5);
  });
});

describe('the printed floor', () => {
  it('a deep river bed under a low bridge stops at the minimum floor', async () => {
    const { applyAreas } = await import('../src/scenery/flatten');
    const g = makeGrid(600, 300, 1, 0, 0, 20);
    const r = { ...newArea('r', 'river', [[300, 290], [300, 10]], 160, 1), inset: 30, erosion: false };
    // the water held 3 mm above the board (as under a low bridge deck), a 30 mm inset asked for
    const caps = { points: [[300, 150]] as [number, number][], halfWidth: 40, level: 3 };
    const out = applyAreas(g, [r], 30, 160, 40, g, undefined, undefined, caps, undefined, { floor: 2 });
    let lowest = Infinity;
    for (const v of out.h) lowest = Math.min(lowest, v);
    expect(lowest).toBeGreaterThanOrEqual(2 - 1e-6);
    // without the floor it would have gone below the board
    const raw = applyAreas(g, [r], 30, 160, 40, g, undefined, undefined, caps);
    let rawLowest = Infinity;
    for (const v of raw.h) rawLowest = Math.min(rawLowest, v);
    expect(rawLowest).toBeLessThan(0);
  });
});
