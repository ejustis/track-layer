import { describe, it, expect } from 'vitest';
import { getManifold } from '../src/geometry/manifold';
import { buildParts } from '../src/pipeline/build';
import { DEMOS } from '../src/project/demos';
import { projectBoard, projectTerrain } from '../src/project/derive';

describe('warnings placed on the board', () => {
  it('puts the too-little-room-under-a-bridge warning on that bridge', async () => {
    const wasm = await getManifold();
    // the Mountain viaduct with its ground level at the track lowered, so the viaduct's deck sits
    // too low for the clearance asked for
    const p = DEMOS.find((d) => d.id === 'mountain-viaduct')!.make(), board = projectBoard(p);
    p.fit.formationHeight = 12; p.fit.bridgeClearance = 12; // (5.5 mm below the board)
    const run = () => buildParts(wasm, {
      scale: p.scale, layout: p.layout, tunnels: p.tunnels, bridges: p.bridges, areas: p.areas, board: board.rings, boardHoles: board.holes,
      terrain: projectTerrain(p, new Map(), board, 2), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids,
      models: [], meshes: {}, previewOnly: true,
    });
    const out = await run();
    const w = out.placedWarnings.find((x) => x.text.includes('bridge over water: the ground and water under it stop at the minimum floor'));
    expect(w).toBeDefined();
    // (along the viaduct's deck, not just somewhere on the board)
    const decks = out.fit.bridges.flatMap((b) => b.deck);
    expect(w!.where.lines!.length).toBeGreaterThan(0);
    for (const l of w!.where.lines!) expect(decks).toContainEqual(l);
    expect(out.warnings.some((x) => x.includes('stop at the minimum floor'))).toBe(false);
    // its fix (the clearance lowered by the shortfall) clears it
    expect(w!.fix).toMatchObject({ fit: { bridgeClearance: expect.any(Number) } });
    expect(w!.fix!.fit.bridgeClearance).toBe(3.5);
    Object.assign(p.fit, w!.fix!.fit);
    expect((await run()).placedWarnings.filter((x) => x.text.includes('stop at the minimum floor'))).toEqual([]);
  }, 60000);
  it("raises the ground level at the track instead when lowering the clearance isn't enough", async () => {
    const wasm = await getManifold();
    const p = DEMOS.find((d) => d.id === 'mountain-viaduct')!.make(), board = projectBoard(p);
    p.fit.formationHeight = 3; p.fit.bridgeClearance = 2;
    const run = () => buildParts(wasm, {
      scale: p.scale, layout: p.layout, tunnels: p.tunnels, bridges: p.bridges, areas: p.areas, board: board.rings, boardHoles: board.holes,
      terrain: projectTerrain(p, new Map(), board, 2), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids,
      models: [], meshes: {}, previewOnly: true,
    });
    const w = (await run()).placedWarnings.find((x) => x.text.includes('stop at the minimum floor'));
    expect(w?.fix?.fit.formationHeight).toBeGreaterThan(3);
    Object.assign(p.fit, w!.fix!.fit);
    expect((await run()).placedWarnings.filter((x) => x.text.includes('stop at the minimum floor') && !x.text.includes('carrying'))).toEqual([]);
  }, 60000);
});
