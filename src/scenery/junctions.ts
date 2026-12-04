import type { Vec2 } from '../core';
import { Area, roadLine, projectOnPolyline, polylineLength, corridor, isRoad } from './areas';

/**
 * Where roads meet. Found from geometry, so they follow the roads as they're edited:
 * - join: the ends of two roads touch (one road continues as another);
 * - tee: one road's end sits on another road (the `main` one) away from its ends;
 * - cross: two roads cross mid-way.
 */
export interface Junction {
  kind: 'join' | 'tee' | 'cross';
  at: Vec2;
  roads: string[];
  /** For a tee, the road that carries on through. */
  main?: string;
  /** Half the width of the widest road there (the junction's paved radius). */
  radius: number;
}

/** How close (mm) an end must be to count as connected. Snapping puts ends exactly on target. */
export const JOIN_TOL = 1.5;

type Seg = { a: Vec2; b: Vec2 };
type Chunk = { x0: number; x1: number; y0: number; y1: number; segs: Seg[] };

/** Polyline split into chunks of segments with bounding boxes, for fast crossing tests. */
function chunks(line: Vec2[], size = 16): Chunk[] {
  const out: Chunk[] = [];
  for (let i = 0; i + 1 < line.length; i += size) {
    const segs: Seg[] = [];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = i; k < Math.min(i + size, line.length - 1); k++) {
      const a = line[k], b = line[k + 1];
      segs.push({ a, b });
      x0 = Math.min(x0, a[0], b[0]); x1 = Math.max(x1, a[0], b[0]); y0 = Math.min(y0, a[1], b[1]); y1 = Math.max(y1, a[1], b[1]);
    }
    out.push({ x0, x1, y0, y1, segs });
  }
  return out;
}

function intersect(p: Seg, q: Seg): Vec2 | null {
  const r: Vec2 = [p.b[0] - p.a[0], p.b[1] - p.a[1]], s: Vec2 = [q.b[0] - q.a[0], q.b[1] - q.a[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const qp: Vec2 = [q.a[0] - p.a[0], q.a[1] - p.a[1]];
  const t = (qp[0] * s[1] - qp[1] * s[0]) / den, u = (qp[0] * r[1] - qp[1] * r[0]) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [p.a[0] + r[0] * t, p.a[1] + r[1] * t] : null;
}

let cache: { key: string; value: Junction[] } | null = null;

/** All junctions between the roads among `areas`. */
export function roadJunctions(areas: Area[], ratio = 160): Junction[] {
  const roads = areas.filter((a) => isRoad(a) && a.pts.length >= 2);
  // (everything the centre line depends on: a wound route and straight stretches over water too)
  const key = `${ratio}:${JSON.stringify(roads.map((a) => [a.id, a.pts, a.handles ?? null, a.curve ?? false, a.width, a.sidewalks, a.sidewalkWidth, a.lanes, a.switchbacks ? a.route ?? null : null, a.straight ?? null]))}`;
  if (cache?.key === key) return cache.value;
  const lines = roads.map((a) => roadLine(a, ratio));
  const lens = lines.map(polylineLength);
  const half = roads.map((a) => { const c = corridor(a, ratio); return Math.max(c.left, c.right); });
  const out: Junction[] = [];
  const near = (p: Vec2, q: Vec2, tol: number) => Math.hypot(p[0] - q[0], p[1] - q[1]) < tol;
  for (let i = 0; i < roads.length; i++) for (let j = i + 1; j < roads.length; j++) {
    const A = lines[i], B = lines[j], found: Vec2[] = [];
    const ends = (L: Vec2[]) => [L[0], L[L.length - 1]];
    const radius = Math.max(half[i], half[j]);
    // ends that touch
    for (const e of ends(A)) for (const f of ends(B)) if (near(e, f, JOIN_TOL)) {
      const at: Vec2 = [(e[0] + f[0]) / 2, (e[1] + f[1]) / 2];
      out.push({ kind: 'join', at, roads: [roads[i].id, roads[j].id], radius }); found.push(at);
    }
    // an end resting on the other road, away from its ends
    const tee = (endsOf: Vec2[], line: Vec2[], L: number, branch: number, main: number) => {
      for (const e of endsOf) {
        if (found.some((f) => near(f, e, JOIN_TOL * 2))) continue;
        const pr = projectOnPolyline(line, e[0], e[1]);
        if (Math.sqrt(pr.d2) < JOIN_TOL && pr.s > JOIN_TOL && pr.s < L - JOIN_TOL) {
          out.push({ kind: 'tee', at: e, roads: [roads[main].id, roads[branch].id], main: roads[main].id, radius }); found.push(e);
        }
      }
    };
    tee(ends(A), B, lens[j], i, j);
    tee(ends(B), A, lens[i], j, i);
    // crossings mid-way (not at a join or tee just found, or at the very ends)
    const cb = chunks(B);
    for (const ca of chunks(A)) for (const c2 of cb) {
      if (ca.x1 < c2.x0 || c2.x1 < ca.x0 || ca.y1 < c2.y0 || c2.y1 < ca.y0) continue;
      for (const p of ca.segs) for (const q of c2.segs) {
        const x = intersect(p, q);
        if (!x || found.some((f) => near(f, x, radius))) continue;
        if ([...ends(A), ...ends(B)].some((e) => near(e, x, JOIN_TOL * 2))) continue;
        out.push({ kind: 'cross', at: x, roads: [roads[i].id, roads[j].id], radius }); found.push(x);
      }
    }
    // Near misses: where one centre line runs onto the other road's paving without quite crossing
    // (a wound switchback grazing a road, a line drawn a hair short), the beds overlap all the same,
    // so the closest point of each such run counts as a junction: a tee where it's at an end, else a cross.
    const tol = Math.min(half[i], half[j]);
    let best: { d: number; k: number; q: Vec2 } | null = null, pts: Vec2[] = [];
    const flush = () => {
      if (!best) return;
      const p = pts[best.k], q = best.q, at: Vec2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      best = null;
      if (found.some((f) => near(f, at, radius * 2))) return;
      const atEndA = ends(A).some((e) => near(e, p, JOIN_TOL * 2)), atEndB = ends(B).some((e) => near(e, q, JOIN_TOL * 2));
      if (atEndA && atEndB) out.push({ kind: 'join', at, roads: [roads[i].id, roads[j].id], radius });
      else if (atEndA || atEndB) out.push({ kind: 'tee', at, roads: [roads[i].id, roads[j].id], main: roads[atEndA ? j : i].id, radius });
      else out.push({ kind: 'cross', at, roads: [roads[i].id, roads[j].id], radius });
      found.push(at);
    };
    const pad = (c: Chunk) => [c.x0 - tol, c.x1 + tol, c.y0 - tol, c.y1 + tol];
    const near2 = cb.map(pad);
    // (A stepped along every millimetre: a straight road has only its two ends for vertices)
    pts = [A[0]];
    for (let k = 1; k < A.length; k++) {
      const a = A[k - 1], b = A[k], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
      for (let m = 1; m <= n; m++) pts.push([a[0] + (b[0] - a[0]) * m / n, a[1] + (b[1] - a[1]) * m / n]);
    }
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      let d = Infinity, q: Vec2 = p;
      for (let c = 0; c < cb.length; c++) {
        const bx = near2[c];
        if (p[0] < bx[0] || p[0] > bx[1] || p[1] < bx[2] || p[1] > bx[3]) continue;
        for (const s of cb[c].segs) {
          const vx = s.b[0] - s.a[0], vy = s.b[1] - s.a[1], l2 = vx * vx + vy * vy;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - s.a[0]) * vx + (p[1] - s.a[1]) * vy) / l2)) : 0;
          const x: Vec2 = [s.a[0] + vx * t, s.a[1] + vy * t], dd = Math.hypot(p[0] - x[0], p[1] - x[1]);
          if (dd < d) { d = dd; q = x; }
        }
      }
      if (d < tol) { if (!best || d < best.d) best = { d, k, q }; }
      else flush();
    }
    flush();
  }
  cache = { key, value: out };
  return out;
}

/** Points along each road's centre line where it should be pulled to, from snapping. */
export function nearestOnRoads(areas: Area[], p: Vec2, maxDist: number, ratio = 160, exclude?: string): Vec2 | null {
  let best: Vec2 | null = null, bd = maxDist;
  for (const a of areas) {
    if (!isRoad(a) || a.pts.length < 2 || a.id === exclude) continue;
    const line = roadLine(a, ratio);
    for (let k = 0; k + 1 < line.length; k++) {
      const u = line[k], v = line[k + 1], dx = v[0] - u[0], dy = v[1] - u[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((p[0] - u[0]) * dx + (p[1] - u[1]) * dy) / L2)) : 0;
      const q: Vec2 = [u[0] + dx * t, u[1] + dy * t], d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < bd) { bd = d; best = q; }
    }
  }
  return best;
}
