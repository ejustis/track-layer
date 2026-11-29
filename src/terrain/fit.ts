import { Vec2, Pose } from '../core';
import { applyAreas } from '../scenery/flatten';
import type { Area } from '../scenery/areas';
import type { RoadGrade } from '../scenery/flatten';
import type { Catalog } from '../catalog/catalog';
import type { WorldPiece } from '../track/layout';
import { sampleSeg } from '../track/geometry';
import { HeightGrid, cloneGrid, sample } from './heightgrid';
import { makeNoise2 } from './noise';
import { distanceField } from './distance';

export interface FitParams {
  formationHeight: number; // ground level at the track (mm above the board)
  seatDepth: number;       // roadbed sinks this far into the formation
  seatTolerance: number;   // extra width each side of the roadbed seat
  shoulder: number;        // flat strip beyond the roadbed, each side
  bankAngle: number;       // degrees
  roofMin: number;         // minimum ground above the tunnel clearance for a tunnel
  clearanceMargin: number; // added around the clearance shape for the bore
  minTunnel: number;       // tunnels shorter than this become cuts
  minCut: number;          // cuts shorter than this between tunnels become tunnel
  mountainSlope: number;   // degrees: how steeply raised tunnel mountains fall away
  /** Rounds the foot and the top of cut banks and embankments (mm; 0 = sharp edges). */
  bankBlend?: number;
}

export function defaultBankBlend(cat: Catalog): number { return cat.scale === 'HO' ? 45 : 30; }

/**
 * A placed tunnel: every bit of track inside its ellipse becomes tunnel, and the terrain is
 * raised so there is enough mountain over the bore (plus a slope down to the surroundings).
 */
export interface TunnelObject {
  id: string;
  x: number; y: number;
  rot: number;     // degrees; the ellipse's long axis
  length: number;  // long axis (mm)
  width: number;   // short axis (mm)
}

export function insideTunnel(t: TunnelObject, x: number, y: number, grow = 0): number {
  const c = Math.cos((t.rot * Math.PI) / 180), s = Math.sin((t.rot * Math.PI) / 180);
  const dx = x - t.x, dy = y - t.y;
  const u = dx * c + dy * s, v = -dx * s + dy * c;
  const a = t.length / 2 + grow, b = t.width / 2 + grow;
  return Math.hypot(u / a, v / b); // <= 1 inside
}

export function defaultFit(cat: Catalog): FitParams {
  const ho = cat.scale === 'HO';
  return {
    formationHeight: ho ? 18 : 12, seatDepth: ho ? 2.5 : 2, seatTolerance: 0.3, shoulder: ho ? 10 : 6,
    bankAngle: 40, mountainSlope: 45, roofMin: ho ? 8 : 6, clearanceMargin: ho ? 3 : 2, minTunnel: ho ? 150 : 80, minCut: ho ? 100 : 60,
    bankBlend: defaultBankBlend(cat),
  };
}

export type SectionKind = 'tunnel' | 'cut';

export interface TrackSample {
  x: number; y: number; h: number;
  piece: number;
  ground: number;   // original terrain height at the centreline
  kind: SectionKind;
  forced: boolean;
}

export interface TunnelRun {
  samples: number[];        // indices into samples, in graph order where possible
  portals: Pose[];          // portal positions, heading pointing out of the tunnel
  length: number;
}

export interface Levels {
  formation: number;
  roadbedBottom: number;
  railTop: number;
  clearanceTop: number;   // top of the train's clearance shape
  boreWallTop: number;    // top of the bore's vertical walls
  boreTop: number;        // apex of the 45° roof
  boreHalfWidth: number;
}

export interface FitResult {
  grid: HeightGrid;       // terrain after flattening, cuts and embankments
  samples: TrackSample[];
  runs: TunnelRun[];
  levels: Levels;
  centrelines: Vec2[][];  // one polyline per path segment
  tunnelLines: Vec2[][];  // centreline pieces that are in tunnel
  /** Roads that had to be steeper than their grade to meet the roads or track they connect to. */
  roadGrades: RoadGrade[];
}

export function levelsFor(cat: Catalog, p: FitParams): Levels {
  const c = cat.constants;
  const roadbedBottom = p.formationHeight - p.seatDepth;
  const railTop = roadbedBottom + c.railTopAboveRoadbedBottom;
  const clearanceTop = railTop + c.clearance.height;
  const boreHalfWidth = c.clearance.width / 2 + p.clearanceMargin;
  // The 45° roof starts at the top of the clearance box: at the box's top corners (half-width + margin
  // in from the wall) the roof is then exactly `margin` above it, so the whole box stays clear.
  const boreWallTop = clearanceTop;
  const boreTop = boreWallTop + boreHalfWidth; // 45° roof meets at the centre
  return { formation: p.formationHeight, roadbedBottom, railTop, clearanceTop, boreWallTop, boreTop, boreHalfWidth };
}

/** Sample graph: nodes along each path, joined to neighbours and to coincident nodes of other paths. */
function buildGraph(wps: WorldPiece[], step: number) {
  const nodes: { x: number; y: number; h: number; piece: number }[] = [];
  const adj: { to: number; w: number }[][] = [];
  const centrelines: Vec2[][] = [];
  const lineNodes: number[][] = [];
  const endNodes: number[] = [];
  wps.forEach((wp, pi) => {
    for (const seg of wp.paths) {
      const s = sampleSeg(seg, step);
      const line: Vec2[] = [];
      const ids: number[] = [];
      let prev = -1;
      s.forEach((p, k) => {
        const id = nodes.length;
        nodes.push({ x: p.x, y: p.y, h: p.h, piece: pi });
        adj.push([]);
        line.push([p.x, p.y]);
        ids.push(id);
        if (prev >= 0) {
          const w = Math.hypot(p.x - nodes[prev].x, p.y - nodes[prev].y);
          adj[prev].push({ to: id, w }); adj[id].push({ to: prev, w });
        }
        if (k === 0 || k === s.length - 1) endNodes.push(id);
        prev = id;
      });
      centrelines.push(line);
      lineNodes.push(ids);
    }
  });
  // join coincident end nodes (piece joints and the shared start of turnout routes)
  for (let a = 0; a < endNodes.length; a++) for (let b = a + 1; b < endNodes.length; b++) {
    const na = nodes[endNodes[a]], nb = nodes[endNodes[b]];
    if (Math.hypot(na.x - nb.x, na.y - nb.y) < 1.0) { adj[endNodes[a]].push({ to: endNodes[b], w: 0 }); adj[endNodes[b]].push({ to: endNodes[a], w: 0 }); }
  }
  return { nodes, adj, centrelines, lineNodes };
}

/** Multi-source geodesic distance along the track graph from every node where src is true. */
function geodesic(adj: { to: number; w: number }[][], src: boolean[]): Float64Array {
  const d = new Float64Array(adj.length).fill(Infinity);
  // Dijkstra with a simple binary heap
  const heap: [number, number][] = [];
  const push = (n: number, v: number) => {
    heap.push([v, n]); let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };
  src.forEach((s, i) => { if (s) { d[i] = 0; push(i, 0); } });
  while (heap.length) {
    const [v, n] = pop();
    if (v > d[n]) continue;
    for (const e of adj[n]) { const nv = v + e.w; if (nv < d[e.to]) { d[e.to] = nv; push(e.to, nv); } }
  }
  return d;
}

function dilate(adj: { to: number; w: number }[][], set: boolean[], r: number): boolean[] {
  const d = geodesic(adj, set);
  return set.map((_, i) => d[i] <= r);
}

function erodeSet(adj: { to: number; w: number }[][], set: boolean[], r: number): boolean[] {
  const inv = set.map((s) => !s);
  if (!inv.some(Boolean)) return set.slice();
  const d = geodesic(adj, inv);
  return set.map((s, i) => s && d[i] > r);
}

/**
 * Fit the terrain to a flat layout: classify tunnel vs cut, flatten the formation,
 * and blend banks (cuts) and embankments at the bank angle.
 */
export function fitTerrain(cat: Catalog, srcIn: HeightGrid, wps: WorldPiece[], p: FitParams, tunnels: TunnelObject[] = [], areas: Area[] = []): FitResult {
  const lv = levelsFor(cat, p);
  const step = Math.max(1, srcIn.cell);
  const { nodes, adj, centrelines, lineNodes } = buildGraph(wps, step * 2);
  const halfRoad = cat.constants.roadbedWidth / 2;
  // Scenery areas are levelled before the fit (so tunnels see the new ground) and again after it
  // (below). Roads crossing the track are pinned to the formation there: a level crossing.
  const areaBlend = p.bankBlend ?? defaultBankBlend(cat);
  // Before the fit, only track that isn't going to be in a tunnel can be crossed (low natural ground,
  // not forced into a tunnel); afterwards, exactly the open track.
  const forcedTunnel = (i: number) => wps[nodes[i].piece].placed.section === 'tunnel' || tunnels.some((t) => insideTunnel(t, nodes[i].x, nodes[i].y) <= 1);
  const pinsFor = (open: (i: number) => boolean) => ({ points: nodes.filter((_, i) => open(i)).map((n) => [n.x, n.y] as Vec2), halfWidth: halfRoad + p.shoulder, level: lv.formation });
  const pins = pinsFor((i) => !forcedTunnel(i) && sample(srcIn, nodes[i].x, nodes[i].y) < lv.boreTop + p.roofMin);
  let src = areas.length ? applyAreas(srcIn, areas, areaBlend, cat.ratio, p.bankAngle, srcIn, pins) : srcIn;
  const needForTunnel = lv.boreTop + p.roofMin;

  // ground under each node: highest point across the roadbed width
  const ground = nodes.map((n) => {
    const nx = -Math.sin((n.h * Math.PI) / 180), ny = Math.cos((n.h * Math.PI) / 180);
    let g = -Infinity;
    for (const o of [-lv.boreHalfWidth, 0, lv.boreHalfWidth]) g = Math.max(g, sample(src, n.x + nx * o, n.y + ny * o));
    return g;
  });
  let tunnel = ground.map((g) => g >= needForTunnel);
  // merge short cuts between tunnels (closing), then drop short tunnels (opening)
  tunnel = erodeSet(adj, dilate(adj, tunnel, p.minCut / 2), p.minCut / 2);
  tunnel = dilate(adj, erodeSet(adj, tunnel, p.minTunnel / 2), p.minTunnel / 2);
  // overrides win
  const forced = nodes.map(() => false);
  nodes.forEach((n, i) => {
    const mode = wps[n.piece].placed.section;
    if (mode === 'tunnel') { tunnel[i] = true; forced[i] = true; }
    else if (mode === 'cut') { tunnel[i] = false; forced[i] = true; }
    else if (tunnels.some((t) => insideTunnel(t, n.x, n.y) <= 1)) { tunnel[i] = true; forced[i] = true; }
  });

  // Forced tunnels (piece overrides and tunnel objects) get a mountain built over them when the
  // ground is too low. The mountain is a smooth hill (full height over the bore and lid, an S-curve
  // flank whose steepest part matches the mountain slope), roughened with noise, and blended into the
  // existing ground with a soft maximum so there is no crease at its foot.
  /** Polylines through consecutive track nodes that satisfy `pred` (for the distance transforms). */
  const runsOf = (pred: (i: number) => boolean): Vec2[][] => {
    const out: Vec2[][] = [];
    for (const ids of lineNodes) {
      let cur: Vec2[] = [];
      for (const i of ids) {
        if (pred(i)) cur.push([nodes[i].x, nodes[i].y]);
        else { if (cur.length) out.push(cur); cur = []; }
      }
      if (cur.length) out.push(cur);
    }
    return out;
  };
  const needIdx = nodes.map((_, i) => i).filter((i) => tunnel[i] && forced[i] && ground[i] < needForTunnel + 1);
  if (needIdx.length || tunnels.length) {
    src = cloneGrid(src);
    const tanM = Math.tan(((p.mountainSlope ?? 45) * Math.PI) / 180);
    const top = needForTunnel + 2;
    const core = lv.boreHalfWidth + 2 * p.roofMin + 6;
    // smoothstep's steepest slope is 1.5 × height / span
    const span = (1.5 * top) / Math.max(tanM, 0.1);
    const flank = (d: number) => (d <= 0 ? top : d >= span ? 0 : top * (1 - smooth01(d / span)));
    const mtn = new Float32Array(src.h.length).fill(-Infinity);
    const isCore = new Uint8Array(src.h.length);
    // one distance transform from the forced track, then the profile as a function of distance
    const needSet = new Set(needIdx);
    const dF = needIdx.length ? distanceField(src, runsOf((i) => needSet.has(i)), [], core + span) : null;
    if (dF) for (let idx = 0; idx < dF.length; idx++) {
      const d = dF[idx];
      if (!Number.isFinite(d)) continue;
      // a gentle crown along the ridge, then the flank
      mtn[idx] = d <= core ? top + (core - d) * 0.3 : flank(d - core);
      if (d <= core) isCore[idx] = 1;
    }
    for (const t of tunnels) {
      const half = Math.max(t.length, t.width) / 2 + span;
      const i0 = Math.max(0, Math.floor((t.x - half - src.x0) / src.cell)), i1 = Math.min(src.nx - 1, Math.ceil((t.x + half - src.x0) / src.cell));
      const j0 = Math.max(0, Math.floor((t.y - half - src.y0) / src.cell)), j1 = Math.min(src.ny - 1, Math.ceil((t.y + half - src.y0) / src.cell));
      const crown = Math.min(t.length, t.width) * 0.35 * tanM * 0.5;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = src.x0 + i * src.cell, y = src.y0 + j * src.cell;
        const r = insideTunnel(t, x, y);
        // distance outside the ellipse along the ray from its centre
        const dOut = r <= 1 ? 0 : (1 - 1 / r) * Math.hypot(x - t.x, y - t.y);
        const h = r <= 1 ? top + crown * (1 - smooth01(r)) : flank(dOut);
        const idx = j * src.nx + i;
        if (h > mtn[idx]) mtn[idx] = h;
        if (r <= 1) isCore[idx] = 1;
      }
    }
    // roughen the raised ground so it reads as rock and scree rather than a casting
    const n1 = makeNoise2(9173), n2 = makeNoise2(4211);
    const blend = 12; // mm: width of the soft blend at the mountain's foot
    for (let j = 0; j < src.ny; j++) for (let i = 0; i < src.nx; i++) {
      const idx = j * src.nx + i;
      let m = mtn[idx];
      if (m === -Infinity) continue;
      const x = src.x0 + i * src.cell, y = src.y0 + j * src.cell;
      const rough = 0.6 * n1(x / 90, y / 90) + 0.4 * n2(x / 35, y / 35);
      m += rough * 0.22 * Math.max(0, m - lv.formation);
      if (isCore[idx]) m = Math.max(m, top);
      src.h[idx] = smoothMax(src.h[idx], m, blend);
    }
  }

  const samples: TrackSample[] = nodes.map((n, i) => ({
    x: n.x, y: n.y, h: n.h, piece: n.piece, ground: ground[i], kind: tunnel[i] ? 'tunnel' : 'cut', forced: forced[i],
  }));

  // tunnel runs = connected components of tunnel nodes
  const runs: TunnelRun[] = [];
  const seen = new Uint8Array(nodes.length);
  for (let s = 0; s < nodes.length; s++) {
    if (!tunnel[s] || seen[s]) continue;
    const comp: number[] = [];
    const stack = [s]; seen[s] = 1;
    while (stack.length) {
      const n = stack.pop()!; comp.push(n);
      for (const e of adj[n]) if (tunnel[e.to] && !seen[e.to]) { seen[e.to] = 1; stack.push(e.to); }
    }
    const portals: Pose[] = [];
    let length = 0;
    for (const n of comp) {
      for (const e of adj[n]) {
        if (tunnel[e.to]) { length += e.w / 2; continue; }
        // edge leaving the tunnel: portal faces from n towards e.to
        const a = nodes[n], b = nodes[e.to];
        portals.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, h: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI });
      }
    }
    runs.push({ samples: comp, portals, length });
  }

  const tunnelLines: Vec2[][] = [];
  for (const ids of lineNodes) {
    let cur: Vec2[] = [];
    for (const i of ids) {
      const pt: Vec2 = [nodes[i].x, nodes[i].y];
      if (tunnel[i]) cur.push(pt); else { if (cur.length > 1) tunnelLines.push(cur); cur = []; }
    }
    if (cur.length > 1) tunnelLines.push(cur);
  }

  // reshape terrain around cut / open sections
  const out = cloneGrid(src);
  const tanA = Math.tan((p.bankAngle * Math.PI) / 180);
  const portalWing = lv.boreHalfWidth + p.roofMin + 4; // portal face half-width
  const flatHalf = halfRoad + p.shoulder;
  // Bank blending: the bank's foot curves up out of the shoulder (a parabolic fillet of width r,
  // so the slope eases from 0 to the bank angle), and its top rounds into the natural ground
  // (a smooth min/max of width r instead of a hard clamp). Both only ever lower a cut bank, so the
  // train's clearance is never reduced.
  const r = Math.max(0, p.bankBlend ?? defaultBankBlend(cat));
  const bankRise = (x: number) => (x <= 0 ? 0 : x < r ? (x * x) / (2 * r) : x - r / 2);
  // Distances to open-cut track and to tunnel track: exact distance transforms, O(cells).
  // Each is capped where it stops mattering (beyond it the banks can't reach any terrain, or the
  // portal protection has fallen below the formation), which matches the old stamped version.
  let maxH = -Infinity;
  for (const v of src.h) if (v > maxH) maxH = v;
  const bankReach = flatHalf + 1.5 * r + Math.max(maxH - lv.formation, lv.formation) / Math.max(tanA, 0.05) + out.cell * 2;
  const tunnelReach = portalWing + Math.max(0, needForTunnel - lv.formation) / Math.max(tanA, 0.05) + 2 * out.cell;
  const best = distanceField(out, runsOf((i) => !tunnel[i]), [], bankReach);
  const bestTunnel = distanceField(out, runsOf((i) => tunnel[i]), [], tunnelReach);
  for (let idx = 0; idx < out.h.length; idx++) {
    const d = best[idx]; // distance to the nearest open-cut track
    if (!Number.isFinite(d)) continue;
    const dT = bestTunnel[idx]; // distance to the nearest tunnel track
    const g = src.h[idx];
    const onTunnelSide = dT < d;
    if (d <= flatHalf && !onTunnelSide) { out.h[idx] = lv.formation; continue; }
    const rise = bankRise(d - flatHalf) * tanA;
    // Upper limit: the cut's banks climb away from open track at the bank angle. Near a tunnel the
    // base of that climb is raised to the height the tunnel needs (falling away from the tunnel's
    // sides at the same angle), so the surface is continuous: a portal face only as tall as needed,
    // wing slopes either side, and the mountain rising straight away behind it instead of a cliff
    // or a flat shelf.
    const protect = Number.isFinite(dT) ? needForTunnel - Math.max(0, dT - portalWing) * tanA : -Infinity;
    const upper = Math.max(lv.formation, protect) + rise; // both climb away from the open track
    const lower = onTunnelSide ? -Infinity : lv.formation - rise;
    if (r <= 0) { out.h[idx] = Math.min(Math.max(g, lower), upper); continue; }
    // Blend width shrinks near the foot, where the cut and fill limits meet, so the shoulder
    // edge stays exactly at the formation instead of picking up a dimple.
    const k = Math.min(r * tanA, (upper - lower) / 2);
    const v = k > 1e-6 ? smoothMax(g, lower, k) : Math.max(g, lower);
    out.h[idx] = k > 1e-6 ? smoothMin(v, upper, k) : Math.min(v, upper);
  }
  // Re-level the scenery areas over the fitted ground so the track's cut banks don't slice through a
  // road or plot further out. The track bed and shoulders always stay as fitted, and the ground over
  // a tunnel never drops below what the tunnel's roof needs.
  const roadGrades: RoadGrade[] = [];
  if (areas.length) {
    const re = applyAreas(out, areas, areaBlend, cat.ratio, p.bankAngle, srcIn, pinsFor((i) => !tunnel[i]), roadGrades);
    for (let idx = 0; idx < out.h.length; idx++) {
      if (re.h[idx] === out.h[idx]) continue;
      const d = best[idx], dT = bestTunnel[idx];
      if (d <= flatHalf + out.cell || dT <= flatHalf + out.cell) continue;
      const roof = Number.isFinite(dT) ? needForTunnel - Math.max(0, dT - portalWing) * tanA : -Infinity;
      out.h[idx] = Math.max(re.h[idx], roof);
    }
  }
  return { grid: out, samples, runs, levels: lv, centrelines, tunnelLines, roadGrades };
}

function smooth01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/** Polynomial smooth minimum: never above min(a, b); equals it once they differ by more than k. */
export function smoothMin(a: number, b: number, k: number): number {
  return -smoothMax(-a, -b, k);
}

/** Polynomial smooth maximum: equals max(a, b) once they differ by more than k. */
export function smoothMax(a: number, b: number, k: number): number {
  const d = Math.abs(a - b);
  return d >= k ? Math.max(a, b) : Math.max(a, b) + ((k - d) * (k - d)) / (4 * k);
}
