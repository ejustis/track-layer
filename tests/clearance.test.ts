import { describe, it, expect } from 'vitest';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { worldPieces } from '../src/track/layout';
import { buildNetwork } from '../src/track/network';
import { fitTerrain, defaultFit, levelsFor } from '../src/terrain/fit';
import { makeGrid } from '../src/terrain/heightgrid';
import { sweptHalfWidth, checkClearance } from '../src/sim/clearance';
import { defaultPreview } from '../src/sim/train';

const N = getCatalog('N');

describe('swept outline', () => {
  it('is half the body width on a straight', () => {
    expect(sweptHalfWidth(Infinity, 130, 91, 18.5).need).toBeCloseTo(9.25);
  });
  it('matches hand-worked values on R249', () => {
    const s = sweptHalfWidth(249, 130, 91, 18.5);
    expect(s.inner).toBeCloseTo(13.44, 2); // middle swings in
    expect(s.outer).toBeCloseTo(13.24, 2); // ends swing out
    expect(s.need).toBeCloseTo(13.44, 2);
    expect(sweptHalfWidth(249, 165, 115.5, 18.5).need).toBeGreaterThan(sweptHalfWidth(315, 165, 115.5, 18.5).need);
  });
});

describe('tunnel clearance', () => {
  const C = { piece: 'R249-45', mirror: false }, s = (piece: string) => ({ piece, mirror: false });
  const side = [s('S248'), C, C, s('S62'), s('S124'), s('S62'), C, C];
  const layout = { pieces: buildChain(N, { x: 300, y: 50, h: 0 }, [...side, ...side]).pieces };
  // a tunnel object over the first corner (after the first S248)
  const corner = worldPieces(N, layout)[2].ends[0];
  const tunnels = [{ id: 't', x: corner.x, y: corner.y, rot: 45, length: 260, width: 120 }];
  const run = (margin: number, carLength: number) => {
    const fit = { ...defaultFit(N), clearanceMargin: margin };
    const r = fitTerrain(N, makeGrid(1000, 900, 2, 0, 0, 10), worldPieces(N, layout), fit, tunnels);
    const train = { ...defaultPreview(160).train, carLength };
    return checkClearance(buildNetwork(N, layout), r, r.grid, levelsFor(N, fit), N.constants.clearance.height, fit.roofMin, fit.clearanceMargin, train);
  };
  it('passes standard N-scale cars', () => {
    const rep = run(2, 105);
    expect(rep.tunnels.length).toBeGreaterThan(0);
    expect(rep.tunnels[0].radius).toBe(249);
    expect(rep.ok).toBe(true);
    expect(rep.fixMargin).toBeNull();
  });
  it('flags a long car and suggests a margin that fits', () => {
    const rep = run(2, 165);
    expect(rep.ok).toBe(false);
    expect(rep.tunnels[0].fits).toBe(false);
    expect(rep.tunnels[0].needBy).toBe('car');
    expect(rep.tight.car.length).toBeGreaterThan(0);
    expect(rep.fixMargin).toBeCloseTo(3.6, 5);
    expect(run(rep.fixMargin!, 165).tunnels.every((t) => t.fits)).toBe(true);
  });
});
