import { describe, it, expect } from 'vitest';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { placeAt, worldPiece, PlacedPiece, worldPieces } from '../src/track/layout';
import { buildNetwork, nextEdge, lookAhead, Heading } from '../src/track/network';
import { placeTrain, advance, reverseTrain, vehiclePoses, pointBehind, trainLength, defaultPreview, TrainSettings } from '../src/sim/train';
import { sampleSeg } from '../src/track/geometry';

const N = getCatalog('N');
const C = { piece: 'R249-45', mirror: false }, s = (piece: string) => ({ piece, mirror: false });
const side = [s('S248'), C, C, s('S62'), s('S124'), s('S62'), C, C];
const oval = () => ({ pieces: buildChain(N, { x: 0, y: 0, h: 0 }, [...side, ...side]).pieces });
const OVAL_LENGTH = 2 * 248 + 2 * 248 + 8 * 249 * Math.PI / 4;

/** S248 → #4 left turnout → S62 on the straight and S62 on the diverging route. */
function junction(): { pieces: PlacedPiece[]; ids: Record<string, string> } {
  const a = placeAt(N, 'S248', { x: 0, y: 0, h: 180 });
  const ta = worldPiece(N, a);
  const t = placeAt(N, 'EP481-15L', ta.ends[1], 0);
  const wt = worldPiece(N, t);
  const st = placeAt(N, 'S62', wt.ends[1], 0);
  const dv = placeAt(N, 'S62', wt.ends[2], 0);
  return { pieces: [a, t, st, dv], ids: { a: a.id, t: t.id, st: st.id, dv: dv.id } };
}

describe('track network', () => {
  it('follows an oval back to the start', () => {
    const net = buildNetwork(N, oval());
    expect(net.edges).toHaveLength(16);
    const la = lookAhead(net, { edge: 0, dir: 1 }, 0, {});
    expect(la.outcome).toBe('loop');
    expect(la.distance).toBeCloseTo(OVAL_LENGTH, 0);
  });
  it('takes the route each turnout is set to', () => {
    const j = junction();
    const net = buildNetwork(N, { pieces: j.pieces });
    expect(net.turnouts).toHaveLength(1);
    const start: Heading = { edge: net.edges.find((e) => net.wps[e.piece].placed.id === j.ids.a)!.id, dir: 1 };
    const straight = lookAhead(net, start, 0, {});
    expect(straight.outcome).toBe('end');
    expect(straight.distance).toBeCloseTo(248 + 126 + 62, 0);
    const diverging = lookAhead(net, start, 0, { [j.ids.t]: 1 });
    expect(diverging.outcome).toBe('end');
    expect(diverging.distance).toBeCloseTo(248 + (481 * 15 * Math.PI) / 180 + 62, 0);
    expect(diverging.facing).toEqual([net.turnouts[0]]);
  });
  it('reports an open end and a turnout set against the train', () => {
    const j = junction();
    const net = buildNetwork(N, { pieces: j.pieces });
    const dv = net.edges.find((e) => net.wps[e.piece].placed.id === j.ids.dv)!;
    // on the diverging spur heading back towards the turnout
    expect(nextEdge(net, { edge: dv.id, dir: -1 }, {}).kind).toBe('against');
    expect(nextEdge(net, { edge: dv.id, dir: -1 }, { [j.ids.t]: 1 }).kind).toBe('next');
    expect(nextEdge(net, { edge: dv.id, dir: 1 }, {})).toMatchObject({ kind: 'end' });
  });
});

describe('preview train', () => {
  const t: TrainSettings = { ...defaultPreview(160).train, carCount: 3 };
  const onTrack = (net: ReturnType<typeof buildNetwork>, x: number, y: number) => {
    let best = Infinity;
    for (const w of net.wps) for (const sg of w.paths) for (const q of sampleSeg(sg, 1)) best = Math.min(best, Math.hypot(q.x - x, q.y - y));
    return best;
  };
  it('keeps every bogie on the rails around the oval', () => {
    const net = buildNetwork(N, oval());
    let st = placeTrain(net, { edge: 0, dir: 1 }, 248, trainLength(t), {});
    for (let k = 0; k < 40; k++) {
      st = advance(net, st, 60, {}, trainLength(t) + 60).state;
      for (const p of vehiclePoses(net, st, t)) {
        expect(onTrack(net, p.front.x, p.front.y)).toBeLessThan(0.6);
        expect(onTrack(net, p.rear.x, p.rear.y)).toBeLessThan(0.6);
      }
    }
  });
  it('spaces vehicles by their lengths plus the coupler gap on a straight', () => {
    const run = { pieces: buildChain(N, { x: 0, y: 0, h: 0 }, Array(4).fill(s('S248'))).pieces };
    const net = buildNetwork(N, run);
    const st = placeTrain(net, { edge: 3, dir: 1 }, 248, trainLength(t), {});
    const ps = vehiclePoses(net, st, t);
    expect(Math.hypot(ps[1].x - ps[0].x, ps[1].y - ps[0].y)).toBeCloseTo((t.locoLength + t.carLength) / 2 + t.gap, 3);
    expect(Math.hypot(ps[2].x - ps[1].x, ps[2].y - ps[1].y)).toBeCloseTo(t.carLength + t.gap, 3);
  });
  it('stops at an open end and reverses onto its own tail', () => {
    const run = { pieces: buildChain(N, { x: 0, y: 0, h: 0 }, Array(4).fill(s('S248'))).pieces };
    const net = buildNetwork(N, run);
    const L = trainLength(t);
    const st = placeTrain(net, { edge: 2, dir: 1 }, 248, L, {});
    const r = advance(net, st, 1000, {}, L + 60);
    expect(r.stop?.kind).toBe('end');
    expect(pointBehind(net, r.state, 0).pose.x).toBeCloseTo(4 * 248, 3);
    const tail = pointBehind(net, r.state, L).pose;
    const back = reverseTrain(net, r.state, L);
    expect(pointBehind(net, back, 0).pose.x).toBeCloseTo(tail.x, 3);
    expect(pointBehind(net, reverseTrain(net, back, L), 0).pose.x).toBeCloseTo(4 * 248, 3);
    expect(worldPieces(N, run)).toHaveLength(4);
  });
});
