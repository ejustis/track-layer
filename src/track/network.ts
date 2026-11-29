import type { Catalog } from '../catalog/catalog';
import type { Pose, Vec2 } from '../core';
import { DEG, normAngle } from '../core';
import { Layout, WorldPiece, worldPieces, connectivity } from './layout';
import { PathSeg, segLength, segPoseAt } from './geometry';

/** One route through one piece (turnouts have two, crossings two). */
export interface Edge {
  id: number;
  piece: number;            // index into Network.wps
  path: number;             // index into the piece's paths (turnouts: 0 = straight, 1 = diverging)
  seg: PathSeg;             // world frame
  length: number;
  /** Piece end index at s = 0 and at s = length. */
  ends: [number, number];
}

export interface Network {
  wps: WorldPiece[];
  edges: Edge[];
  /** Turnouts, by piece index. */
  turnouts: number[];
  /** The piece end joined to (piece, end), if any. */
  link(piece: number, end: number): { piece: number; end: number } | null;
  /** Edges that touch (piece, end). */
  edgesAt(piece: number, end: number): Edge[];
}

/** Turnout settings by placed-piece id: 0 = straight, 1 = diverging (missing = straight). */
export type Routes = Record<string, number>;

/** Build the routing graph: every path of every piece, tied to the piece ends it runs between. */
export function buildNetwork(cat: Catalog, layout: Layout): Network {
  const wps = worldPieces(cat, layout);
  const edges: Edge[] = [];
  const at = new Map<string, Edge[]>();
  wps.forEach((wp, pi) => {
    wp.paths.forEach((seg, k) => {
      const L = segLength(seg), a = seg.start, b = segPoseAt(seg, L);
      const nearest = (p: Pose) => {
        let best = 0, bd = Infinity;
        wp.ends.forEach((e, i) => { const d = Math.hypot(e.x - p.x, e.y - p.y); if (d < bd) { bd = d; best = i; } });
        return best;
      };
      const e: Edge = { id: edges.length, piece: pi, path: k, seg, length: L, ends: [nearest(a), nearest(b)] };
      edges.push(e);
      for (const end of e.ends) { const key = `${pi}:${end}`; at.set(key, [...(at.get(key) ?? []), e]); }
    });
  });
  const linkMap = new Map<string, { piece: number; end: number }>();
  for (const [a, b] of connectivity(wps).links) {
    linkMap.set(`${a.piece}:${a.end}`, { piece: b.piece, end: b.end });
    linkMap.set(`${b.piece}:${b.end}`, { piece: a.piece, end: a.end });
  }
  const turnouts = wps.map((w, i) => (cat.pieces[w.placed.piece]?.kind === 'turnout' ? i : -1)).filter((i) => i >= 0);
  return { wps, edges, turnouts, link: (p, e) => linkMap.get(`${p}:${e}`) ?? null, edgesAt: (p, e) => at.get(`${p}:${e}`) ?? [] };
}

/** Travelling along an edge: +1 from s = 0 to s = length, −1 the other way. */
export interface Heading { edge: number; dir: 1 | -1 }

export type Step =
  | { kind: 'next'; next: Heading; facing?: number }          // facing = turnout piece chosen by its route
  | { kind: 'against'; next: Heading; turnout: number }        // trailing through a turnout set the other way
  | { kind: 'end'; piece: number; end: number };              // open end of track

const routeOf = (net: Network, routes: Routes, piece: number) => (routes[net.wps[piece].placed.id] ?? 0);

/** The edge after leaving `h` at its far end. */
export function nextEdge(net: Network, h: Heading, routes: Routes): Step {
  const e = net.edges[h.edge];
  const exit = h.dir > 0 ? e.ends[1] : e.ends[0];
  const to = net.link(e.piece, exit);
  if (!to) return { kind: 'end', piece: e.piece, end: exit };
  const cands = net.edgesAt(to.piece, to.end);
  if (!cands.length) return { kind: 'end', piece: e.piece, end: exit };
  const isTurnout = net.turnouts.includes(to.piece);
  if (cands.length > 1) {
    // entering a turnout at its points: the route decides
    const r = routeOf(net, routes, to.piece);
    const pick = cands.find((c) => c.path === r) ?? cands[0];
    return { kind: 'next', next: { edge: pick.id, dir: pick.ends[0] === to.end ? 1 : -1 }, facing: isTurnout ? to.piece : undefined };
  }
  const c = cands[0];
  const next: Heading = { edge: c.id, dir: c.ends[0] === to.end ? 1 : -1 };
  if (isTurnout && to.end !== 0 && c.path !== routeOf(net, routes, to.piece)) return { kind: 'against', next, turnout: to.piece };
  return { kind: 'next', next };
}

/** Pose at distance `t` travelled along a heading (0 = where it enters the edge). Heading h is the travel direction. */
export function poseAlong(net: Network, h: Heading, t: number): Pose {
  const e = net.edges[h.edge];
  const s = h.dir > 0 ? t : e.length - t;
  const p = segPoseAt(e.seg, Math.max(0, Math.min(e.length, s)));
  return h.dir > 0 ? p : { ...p, h: normAngle(p.h + 180) };
}

/** Signed curvature radius of an edge (Infinity on straights). */
export function edgeRadius(net: Network, edge: number): number {
  const s = net.edges[edge].seg;
  return s.type === 'arc' ? s.radius : Infinity;
}

export interface LookAhead {
  outcome: 'loop' | 'end' | 'against' | 'far';
  /** Distance from the head to the loop point, open end or wrongly set turnout (mm). */
  distance: number;
  /** Centre-line points of the route ahead, for drawing. */
  points: Vec2[];
  turnout?: number;
  /** Turnouts passed at their points, in order (piece indices). */
  facing: number[];
}

/**
 * Follow the route from a heading at distance `t` into it, without moving anything, until it comes back
 * to where it started (a loop), reaches an open end, runs through a turnout set against it, or `max` mm.
 */
export function lookAhead(net: Network, start: Heading, t: number, routes: Routes, max = 20000): LookAhead {
  const pts: Vec2[] = [];
  const push = (h: Heading, a: number, b: number) => {
    const n = Math.max(1, Math.ceil((b - a) / 8));
    for (let k = 0; k <= n; k++) { const p = poseAlong(net, h, a + ((b - a) * k) / n); pts.push([p.x, p.y]); }
  };
  const facing: number[] = [];
  let h = start, dist = net.edges[h.edge].length - t;
  push(h, t, net.edges[h.edge].length);
  const seen = new Set<string>();
  for (let guard = 0; guard < 5000 && dist < max; guard++) {
    const st = nextEdge(net, h, routes);
    if (st.kind === 'end') return { outcome: 'end', distance: dist, points: pts, facing };
    if (st.kind === 'against') return { outcome: 'against', distance: dist, points: pts, turnout: st.turnout, facing };
    if (st.facing !== undefined) facing.push(st.facing);
    h = st.next;
    const L = net.edges[h.edge].length;
    if (h.edge === start.edge && h.dir === start.dir) { push(h, 0, t); return { outcome: 'loop', distance: dist + t, points: pts, facing }; }
    const key = `${h.edge}:${h.dir}`;
    if (seen.has(key)) return { outcome: 'loop', distance: dist, points: pts, facing }; // a loop that doesn't pass the start
    seen.add(key);
    push(h, 0, L);
    dist += L;
  }
  return { outcome: 'far', distance: dist, points: pts, facing };
}

/** Heading in degrees → unit vector. */
export const dirVec = (h: number): Vec2 => [Math.cos(h * DEG), Math.sin(h * DEG)];
