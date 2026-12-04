import { Vec2, pointInPolygon } from '../core';
import type { Catalog } from '../catalog/catalog';
import type { WorldPiece } from '../track/layout';
import { sampleSeg, segLength } from '../track/geometry';
import { Area, areaPath, corridor as areaCorridor, isRiver, isWater, projectOnPolyline, roadLine } from '../scenery/areas';
import { HeightGrid, sample, linePass } from './heightgrid';
import { Lattice, nearestSeed } from './distance';
import type { FitParams, TunnelObject, BridgeObject } from './fit';
import { insideTunnel, insideBridge, levelsFor } from './fit';

/**
 * Track on a grade. The track bed rises and falls with the ground, never steeper than the steepest
 * grade (Fit tab, 0–3 %), and never below the formation height. Rigid sectional track sits in a
 * printed seat, so the profile is fixed at the rail joints and runs in a straight ramp along each
 * piece; turnouts and crossings sit level. Where two pieces meet, the grade changes by no more than
 * MAX_JOINT_BREAK (what the rail joiners take without lifting a piece out of its seat).
 */

/** Largest change of grade at a rail joint (rise per run). */
export const MAX_JOINT_BREAK = 0.01;
/** The steepest grade the setting allows (percent). */
export const MAX_GRADE_LIMIT = 3;
export const DEFAULT_MAX_GRADE = 1;

export const maxGradeOf = (p: FitParams) => Math.max(0, Math.min(MAX_GRADE_LIMIT, p.maxGrade ?? 0)) / 100;

export interface RiseProfile {
  /** Rise (mm above the formation height) at each end of each piece: [piece][end]. */
  endRise: number[][];
  /** For each piece's paths, the piece end at its start and at its finish (-1 = none matched). */
  pathEnds: [number, number][][];
  /** Steepest grade change left at a joint after smoothing (rise per run). */
  worstBreak: number;
  /** Where that is (or null). */
  worstAt: Vec2 | null;
  /** Highest rise anywhere. */
  max: number;
}

/** A flat profile: every piece at the formation height. */
export function flatRise(wps: WorldPiece[]): RiseProfile {
  return { endRise: wps.map((w) => w.ends.map(() => 0)), pathEnds: wps.map((w) => w.paths.map(() => [-1, -1] as [number, number])), worstBreak: 0, worstAt: null, max: 0 };
}

/** Rise at fraction t (0–1) along path `path` of piece `piece`. */
export function riseOnPath(r: RiseProfile, piece: number, path: number, t: number): number {
  const ends = r.endRise[piece];
  if (!ends || !ends.length) return 0;
  const pe = r.pathEnds[piece]?.[path];
  if (!pe || pe[0] < 0 || pe[1] < 0) return ends[0] ?? 0;
  return ends[pe[0]] + (ends[pe[1]] - ends[pe[0]]) * t;
}

/** True when every piece is at the formation height. */
export const isFlat = (r: RiseProfile | null | undefined) => !r || r.max <= 1e-9;

/** Something on the track that the ground under it shouldn't steer the grade: water, tunnels, bridges, forced sections. */
function skipper(cat: Catalog, wps: WorldPiece[], tunnels: TunnelObject[], bridges: BridgeObject[], areas: Area[]) {
  bridges = bridges.filter((b) => !b.road); // (bridges on roads and paths don't touch the track)
  const waters = areas.filter((a) => isWater(a) && a.pts.length >= (a.shape === 'path' ? 2 : 3)).map((a) => isRiver(a)
    ? { line: roadLine(a, cat.ratio), half: areaCorridor(a, cat.ratio).road / 2, poly: null as Vec2[] | null }
    : { line: null as Vec2[] | null, half: 0, poly: areaPath(a) });
  // a margin around water so the run-up to a bridge doesn't dip towards it
  const margin = cat.scale === 'HO' ? 60 : 40;
  const wet = (x: number, y: number) => waters.some((w) => {
    if (w.poly) return pointInPolygon([x, y], w.poly);
    const pr = projectOnPolyline(w.line!, x, y);
    return pr.beyond <= margin && Math.abs(pr.lateral) <= w.half + margin;
  });
  return (piece: number, x: number, y: number) => {
    const sec = wps[piece].placed.section;
    if (sec === 'tunnel' || sec === 'bridge') return true;
    if (tunnels.some((t) => insideTunnel(t, x, y) <= 1)) return true;
    if (bridges.some((b) => insideBridge(b, x, y, 20) <= 1)) return true;
    return waters.length > 0 && wet(x, y);
  };
}

/**
 * Work out the track's rise above the formation height from the natural ground.
 * `ground` is the terrain before the fit (it reads only that, the layout and the params, so the fit
 * and the views get the same answer).
 */
export function trackRise(cat: Catalog, wps: WorldPiece[], ground: HeightGrid, p: FitParams, tunnels: TunnelObject[] = [], bridges: BridgeObject[] = [], areas: Area[] = []): RiseProfile {
  const g = maxGradeOf(p);
  const flat = flatRise(wps);
  if (g <= 0 || !wps.length) return flat;

  // ----- height variables: piece ends joined where pieces connect, all ends of a multi-path piece joined -----
  const endIds: number[][] = [];
  const pos: { x: number; y: number }[] = [];
  wps.forEach((w) => endIds.push(w.ends.map((e) => { pos.push({ x: e.x, y: e.y }); return pos.length - 1; })));
  const parent = pos.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
  // join coincident ends (piece joints)
  const cellOf = (x: number, y: number) => `${Math.round(x / 2)},${Math.round(y / 2)}`;
  const buckets = new Map<string, number[]>();
  pos.forEach((q, i) => { const k = cellOf(q.x, q.y); (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(i); });
  pos.forEach((q, i) => {
    const bx = Math.round(q.x / 2), by = Math.round(q.y / 2);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const j of buckets.get(`${bx + dx},${by + dy}`) ?? []) {
      if (j > i && Math.hypot(pos[j].x - q.x, pos[j].y - q.y) < 1.0) join(i, j);
    }
  });
  wps.forEach((w, k) => { if (w.paths.length > 1) for (const e of endIds[k]) join(endIds[k][0], e); });

  // path ends: which piece end each path starts and finishes at
  const pathEnds: [number, number][][] = wps.map((w) => w.paths.map((seg) => {
    const s = sampleSeg(seg, 1e9);
    const a = s[0], b = s[s.length - 1];
    const near = (x: number, y: number) => { let best = -1, bd = 1.0; w.ends.forEach((e, i) => { const d = Math.hypot(e.x - x, e.y - y); if (d < bd) { bd = d; best = i; } }); return best; };
    return [near(a.x, a.y), near(b.x, b.y)] as [number, number];
  }));

  // compact variable ids
  const varOf = new Map<number, number>();
  const V = (end: number) => { const r = find(end); let v = varOf.get(r); if (v === undefined) { v = varOf.size; varOf.set(r, v); } return v; };
  const endVar = endIds.map((ids) => ids.map(V));
  const nv = varOf.size;

  // edges: each single-path piece joins its two ends
  interface Edge { a: number; b: number; L: number }
  const edges: Edge[] = [];
  const adj: { to: number; L: number; e: number }[][] = Array.from({ length: nv }, () => []);
  wps.forEach((w, k) => {
    if (w.paths.length !== 1) return;
    const [s, f] = pathEnds[k][0];
    if (s < 0 || f < 0) return;
    const a = endVar[k][s], b = endVar[k][f];
    if (a === b) return;
    const L = segLength(w.paths[0]);
    adj[a].push({ to: b, L, e: edges.length }); adj[b].push({ to: a, L, e: edges.length });
    edges.push({ a, b, L });
  });

  // ----- targets: the ground near each joint, along the pieces that meet there -----
  const skip = skipper(cat, wps, tunnels, bridges, areas);
  const W = cat.scale === 'HO' ? 250 : 150;
  const lv = levelsFor(cat, p), tunnelGround = lv.boreTop + p.roofMin;
  const sum = new Float64Array(nv), cnt = new Float64Array(nv);
  wps.forEach((w, k) => w.paths.forEach((seg, pi) => {
    const L = segLength(seg), pts = sampleSeg(seg, 4), pe = pathEnds[k][pi];
    pts.forEach((q, i) => {
      const s = (L * i) / Math.max(1, pts.length - 1);
      if (skip(k, q.x, q.y)) return;
      const h = sample(ground, q.x, q.y);
      // ground high enough for a tunnel keeps its tunnel: the grade follows rolling ground, not mountains
      if (h >= tunnelGround) return;
      // weight each point towards the nearer end, fading over W
      for (const [end, d] of [[pe[0], s], [pe[1], L - s]] as [number, number][]) {
        if (end < 0 || d > W) continue;
        const wt = 1 - d / W;
        const v = endVar[k][end];
        sum[v] += h * wt; cnt[v] += wt;
      }
    });
  }));
  const target = new Float64Array(nv).fill(NaN);
  for (let v = 0; v < nv; v++) if (cnt[v] > 1e-6) target[v] = Math.max(0, sum[v] / cnt[v] - p.formationHeight);
  if (!Array.from(target).some((t) => t === t)) return { ...flat, pathEnds };

  // ----- grade-limited envelopes (Bellman-Ford on the small joint graph) -----
  const relax = (h: Float64Array, sign: 1 | -1) => {
    for (let it = 0; it < nv + 1; it++) {
      let changed = false;
      for (const e of edges) {
        const d = g * e.L;
        if (sign > 0) {
          if (h[e.a] + d < h[e.b] - 1e-12) { h[e.b] = h[e.a] + d; changed = true; }
          if (h[e.b] + d < h[e.a] - 1e-12) { h[e.a] = h[e.b] + d; changed = true; }
        } else {
          if (h[e.a] - d > h[e.b] + 1e-12) { h[e.b] = h[e.a] - d; changed = true; }
          if (h[e.b] - d > h[e.a] + 1e-12) { h[e.a] = h[e.b] - d; changed = true; }
        }
      }
      if (!changed) break;
    }
  };
  const up = new Float64Array(nv), lo = new Float64Array(nv);
  for (let v = 0; v < nv; v++) { up[v] = target[v] === target[v] ? target[v] : Infinity; lo[v] = target[v] === target[v] ? target[v] : -Infinity; }
  relax(up, 1); relax(lo, -1);
  const h = new Float64Array(nv);
  for (let v = 0; v < nv; v++) {
    const a = up[v], b = lo[v];
    h[v] = Number.isFinite(a) && Number.isFinite(b) ? (a + b) / 2 : Number.isFinite(a) ? a : Number.isFinite(b) ? b : 0;
    if (!(h[v] >= 0)) h[v] = 0;
  }

  // ----- ease the grade change at each joint between two pieces -----
  // A joint with exactly two pieces meeting: move its height so the change of grade is at most the limit.
  const through = [] as { v: number; a: number; La: number; b: number; Lb: number }[];
  for (let v = 0; v < nv; v++) if (adj[v].length === 2) through.push({ v, a: adj[v][0].to, La: adj[v][0].L, b: adj[v][1].to, Lb: adj[v][1].L });
  const breakAt = (t: typeof through[number]) => (h[t.b] - h[t.v]) / t.Lb - (h[t.v] - h[t.a]) / t.La;
  for (let round = 0; round < 3; round++) {
    for (let it = 0; it < 200; it++) {
      let worst = 0;
      for (const t of through) {
        const br = breakAt(t);
        if (Math.abs(br) <= MAX_JOINT_BREAK * 0.98) continue;
        worst = Math.max(worst, Math.abs(br));
        const B = Math.sign(br) * MAX_JOINT_BREAK * 0.95;
        h[t.v] = Math.max(0, (h[t.b] / t.Lb + h[t.a] / t.La - B) / (1 / t.La + 1 / t.Lb));
      }
      if (worst <= MAX_JOINT_BREAK) break;
    }
    // hold the steepest grade (the lowest grade-limited profile under this one)
    relax(h, 1);
  }
  for (let v = 0; v < nv; v++) if (!(h[v] >= 0)) h[v] = 0;

  let worstBreak = 0, worstAt: Vec2 | null = null;
  const varPos = new Array<Vec2>(nv);
  endIds.forEach((ids, k) => ids.forEach((id, e) => { varPos[endVar[k][e]] = [pos[id].x, pos[id].y]; }));
  for (const t of through) { const b = Math.abs(breakAt(t)); if (b > worstBreak) { worstBreak = b; worstAt = varPos[t.v]; } }

  const endRise = endVar.map((vs) => vs.map((v) => h[v]));
  let max = 0;
  for (const v of h) max = Math.max(max, v);
  return { endRise, pathEnds, worstBreak, worstAt, max };
}

/** Steepest grade along any piece (rise per run). */
export function steepestTrackGrade(r: RiseProfile, wps: WorldPiece[]): number {
  let m = 0;
  wps.forEach((w, k) => w.paths.forEach((seg, pi) => {
    const L = segLength(seg);
    if (L > 0) m = Math.max(m, Math.abs(riseOnPath(r, k, pi, 1) - riseOnPath(r, k, pi, 0)) / L);
  }));
  return m;
}

/** Track centre points with their rise, every `step` mm. */
export function risePoints(r: RiseProfile, wps: WorldPiece[], step: number): { p: Vec2; z: number }[] {
  const out: { p: Vec2; z: number }[] = [];
  wps.forEach((w, k) => w.paths.forEach((seg, pi) => {
    const pts = sampleSeg(seg, step);
    pts.forEach((q, i) => out.push({ p: [q.x, q.y], z: riseOnPath(r, k, pi, i / Math.max(1, pts.length - 1)) }));
  }));
  return out;
}

/** The rise as a grid: the nearest track's rise, eased between tracks at different heights. */
export interface RiseGrid extends Lattice { h: Float32Array; max: number }

/**
 * Rise on a lattice: every cell takes the rise of the nearest bit of track. Beyond `exact` mm from the
 * track the value is blended with a blurred copy, so ground between two tracks at different heights
 * slopes from one to the other instead of stepping at the midline.
 */
export function riseGrid(r: RiseProfile, wps: WorldPiece[], lat: Lattice, exact: number, blur: number): RiseGrid {
  const N = lat.nx * lat.ny;
  const out = new Float32Array(N);
  if (isFlat(r)) return { nx: lat.nx, ny: lat.ny, cell: lat.cell, x0: lat.x0, y0: lat.y0, h: out, max: 0 };
  const pts = risePoints(r, wps, Math.max(0.5, lat.cell / 2));
  const seed = new Int32Array(N).fill(-1);
  pts.forEach((q, k) => {
    const i = Math.round((q.p[0] - lat.x0) / lat.cell), j = Math.round((q.p[1] - lat.y0) / lat.cell);
    if (i >= 0 && j >= 0 && i < lat.nx && j < lat.ny) seed[j * lat.nx + i] = k;
  });
  const { dist, idx } = nearestSeed(lat.nx, lat.ny, seed);
  for (let k = 0; k < N; k++) out[k] = idx[k] >= 0 ? pts[idx[k]].z : 0;
  const rad = Math.max(1, Math.round(blur / lat.cell));
  if (blur > 0) {
    const a = new Float32Array(out), b = new Float32Array(N);
    for (let k = 0; k < 2; k++) { linePass(a, b, lat.nx, lat.ny, true, rad, 'mean'); linePass(b, a, lat.nx, lat.ny, false, rad, 'mean'); }
    for (let k = 0; k < N; k++) {
      const d = dist[k] * lat.cell;
      const t = Math.max(0, Math.min(1, (d - exact) / Math.max(blur, 1e-6)));
      const s = t * t * (3 - 2 * t);
      out[k] = out[k] + (a[k] - out[k]) * s;
    }
  }
  let max = 0;
  for (const v of out) if (v > max) max = v;
  return { nx: lat.nx, ny: lat.ny, cell: lat.cell, x0: lat.x0, y0: lat.y0, h: out, max };
}

/** Bilinear rise at (x, y); 0 without a grid. */
export function riseAt(rg: RiseGrid | null | undefined, x: number, y: number): number {
  if (!rg || rg.max <= 0) return 0;
  return sample(rg as unknown as HeightGrid, x, y);
}
