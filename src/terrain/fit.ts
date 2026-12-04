import { Vec2, Pose } from '../core';
import { applyAreas } from '../scenery/flatten';
import { Area, areaPath, corridor as areaCorridor, isRiver, isWater, projectOnPolyline, roadLine } from '../scenery/areas';
import type { RoadGrade, RiverHeld } from '../scenery/flatten';
import type { Catalog } from '../catalog/catalog';
import type { WorldPiece } from '../track/layout';
import { sampleSeg } from '../track/geometry';
import { HeightGrid, cloneGrid, sample, linePass, groundDetail } from './heightgrid';
import { makeNoise2 } from './noise';
import { distanceField } from './distance';
import type { TrackPins, RoadBridge, StraightSettings, Roofs, TrackClear, BridgeClash } from '../scenery/flatten';
import { trackRise, riseGrid, riseOnPath, RiseProfile, RiseGrid, flatRise, DEFAULT_MAX_GRADE } from './grade';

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
  /** Bridges: thickness of the printed deck under the roadbed (mm). */
  bridgeDeck?: number;
  /** Bridges: clear height under the deck, down to the water or the ground (mm). */
  bridgeClearance?: number;
  /** Bridges: longest span without support; longer bridges get piers, and the deck splits over them (mm). */
  bridgeSpan?: number;
  /** Bridges: the style a bridge is built in unless it sets its own (default girder). */
  bridgeStyle?: BridgeStyle;
  /** Steepest grade the track may climb at, in percent (0–3; 0 = all at the formation height). */
  maxGrade?: number;
}

/** How a bridge is built: deck girders, a through truss, a timber trestle or a masonry viaduct. */
export type BridgeStyle = 'girder' | 'truss' | 'trestle' | 'viaduct';
export const BRIDGE_STYLES: [BridgeStyle, string][] = [['girder', 'Girder'], ['truss', 'Truss'], ['trestle', 'Trestle'], ['viaduct', 'Viaduct']];
export const bridgeStyleOf = (p: FitParams, own?: BridgeStyle): BridgeStyle => own ?? p.bridgeStyle ?? 'girder';

/** Bridge settings with the scale's defaults filled in, plus the fixed sizes that go with them. */
export function bridgeSettings(cat: Catalog, p: FitParams) {
  const ho = cat.scale === 'HO';
  return {
    deck: p.bridgeDeck ?? (ho ? 5 : 3.5),
    clearance: p.bridgeClearance ?? (ho ? 6 : 3),
    span: p.bridgeSpan ?? (ho ? 220 : 130),
    /** How far the deck rests on the ground at each end. */
    bearing: ho ? 14 : 9,
    /** Side walls that keep the roadbed on the deck. */
    parapet: ho ? 2.4 : 1.6,
    parapetHeight: ho ? 5 : 3,
    /** Pier thickness along the track (each deck end rests on half of it). */
    pier: ho ? 24 : 16,
    /** Girder style: depth of the plate girders under the deck edges. */
    girderDepth: ho ? 8 : 5,
    /** Truss style: height of the truss sides above the deck top (clear of the train, plus the top chord). */
    trussHeight: cat.constants.railTopAboveRoadbedBottom + cat.constants.clearance.height + (ho ? 2.4 : 1.6) + 2,
    /** Trestle style: distance between bents. */
    bentSpacing: ho ? 40 : 24,
    /** Viaduct style: arch bay (pier centre to pier centre). */
    archBay: ho ? 70 : 42,
    /** Thinnest printed member (truss bars, trestle posts). */
    member: ho ? 1.8 : 1.2,
  };
}

/** What the straight stretches of roads over water are worked out from (see updateStraights). */
export function straightSettings(cat: Catalog, p: FitParams): StraightSettings {
  const b = bridgeSettings(cat, p);
  return {
    bridge: { deck: b.deck, clearance: b.clearance, bearing: b.bearing, parapet: b.parapet, parapetHeight: b.parapetHeight, span: b.span, pier: b.pier, style: bridgeStyleOf(p), girderDepth: b.girderDepth },
    bankAngle: p.bankAngle ?? 40, blend: p.bankBlend ?? defaultBankBlend(cat), cell: 4,
  };
}

/** Depth of a bridge style's structure below the deck underside (what the clearance is measured from). */
export function styleDepth(cat: Catalog, p: FitParams, style: BridgeStyle): number {
  return style === 'girder' ? bridgeSettings(cat, p).girderDepth : 0;
}

/** Highest the ground or water may be under a bridge of this style (at the formation height). */
export function underDeckFor(cat: Catalog, p: FitParams, lv: Levels, style: BridgeStyle): number {
  return lv.underDeck - styleDepth(cat, p, style);
}

/**
 * A placed bridge: track inside the rectangle is carried on a printed deck, and the ground beneath is
 * kept (or cut) at least the bridge clearance below it, so it reads as a bridge over a gully or valley.
 * With `road` set it carries that road or hiking path instead (and the track ignores it).
 */
export interface BridgeObject {
  id: string;
  x: number; y: number;
  rot: number;     // degrees; along the track (or road)
  length: number;  // along the track (mm)
  width: number;   // across (mm)
  /** Bridge style (unset: the Fit tab's default). Also styles any bridge over water it covers. */
  style?: BridgeStyle;
  /** The road or hiking path (area id) this bridge carries; unset: it carries the track. */
  road?: string;
}

/** Placed bridges that carry the track (not a road or path). */
export const trackBridgeObjects = (bridges: BridgeObject[] = []) => bridges.filter((b) => !b.road);
/** Placed bridges that carry a road or path. */
export const roadBridgeObjects = (bridges: BridgeObject[] = []) => bridges.filter((b) => !!b.road);

/** <= 1 inside the bridge's rectangle (grown by `grow` mm). */
export function insideBridge(b: BridgeObject, x: number, y: number, grow = 0): number {
  const c = Math.cos((b.rot * Math.PI) / 180), s = Math.sin((b.rot * Math.PI) / 180);
  const dx = x - b.x, dy = y - b.y;
  const u = dx * c + dy * s, v = -dx * s + dy * c;
  return Math.max(Math.abs(u) / (b.length / 2 + grow), Math.abs(v) / (b.width / 2 + grow));
}

/** Corners of a bridge's rectangle. */
export function bridgeCorners(b: BridgeObject): Vec2[] {
  const c = Math.cos((b.rot * Math.PI) / 180), s = Math.sin((b.rot * Math.PI) / 180), L = b.length / 2, W = b.width / 2;
  return ([[-L, -W], [L, -W], [L, W], [-L, W]] as Vec2[]).map(([u, v]) => [b.x + u * c - v * s, b.y + u * s + v * c]);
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
    bridgeDeck: ho ? 5 : 3.5, bridgeClearance: ho ? 6 : 3, bridgeSpan: ho ? 220 : 130,
    bridgeStyle: 'girder', maxGrade: DEFAULT_MAX_GRADE,
  };
}

export type SectionKind = 'tunnel' | 'cut' | 'bridge';

export interface TrackSample {
  x: number; y: number; h: number;
  piece: number;
  /** Rise of the track above the formation height here (the grade). */
  z: number;
  ground: number;   // original terrain height at the centreline
  kind: SectionKind;
  forced: boolean;
}

export interface TunnelRun {
  samples: number[];        // indices into samples, in graph order where possible
  portals: Pose[];          // portal positions, heading pointing out of the tunnel
  length: number;
}

/** A stretch of track carried on a bridge. */
export interface BridgeRun {
  samples: number[];
  /** Span between the abutments (mm along the track). */
  length: number;
  /** Deck centre lines: the span plus the bearing at each end, in order where the track allows. */
  deck: Vec2[][];
  /** Where the deck splits over a pier (positions along the deck lines). */
  piers: Pose[];
  /** Over water (a river or lake) rather than a dry gully. */
  water: boolean;
  /** How it's built. */
  style: BridgeStyle;
  /** Rise of the track above the formation height at each point of each deck line. */
  deckRise: number[][];
}

export interface Levels {
  formation: number;
  roadbedBottom: number;
  railTop: number;
  clearanceTop: number;   // top of the train's clearance shape
  boreWallTop: number;    // top of the bore's vertical walls
  boreTop: number;        // apex of the 45° roof
  boreHalfWidth: number;
  /** Underside of a bridge deck. */
  deckBottom: number;
  /** Highest the ground or water may be under a bridge. */
  underDeck: number;
  /** Half-width of a bridge deck, parapets included. */
  deckHalfWidth: number;
}

export interface FitResult {
  grid: HeightGrid;       // terrain after flattening, cuts and embankments
  samples: TrackSample[];
  runs: TunnelRun[];
  levels: Levels;
  centrelines: Vec2[][];  // one polyline per path segment
  tunnelLines: Vec2[][];  // centreline pieces that are in tunnel
  bridgeLines: Vec2[][];  // centreline pieces carried on bridges
  bridges: BridgeRun[];
  /** Roads that had to be steeper than their grade to meet the roads or track they connect to. */
  roadGrades: RoadGrade[];
  /** Rivers a road's bridge holds below their own level (the road crosses lower than the water). */
  riversHeld: RiverHeld[];
  /** Roads carried over rivers and lakes on printed decks. */
  roadBridges: RoadBridge[];
  /** Road bridges whose water runs too close by the track for the deck to keep off it. */
  bridgeClashes: BridgeClash[];
  /** The track's grade: rise above the formation height at every piece end. */
  rise: RiseProfile;
  /** The same as a grid over the terrain (the nearest track's rise). */
  riseGrid: RiseGrid;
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
  const b = bridgeSettings(cat, p);
  const deckBottom = roadbedBottom - b.deck;
  const deckHalfWidth = Math.max(c.roadbedWidth / 2 + p.seatTolerance, c.clearance.width / 2 + 0.5) + b.parapet;
  return { formation: p.formationHeight, roadbedBottom, railTop, clearanceTop, boreWallTop, boreTop, boreHalfWidth, deckBottom, underDeck: deckBottom - b.clearance, deckHalfWidth };
}

/**
 * Where the track may bridge water, for working out river levels outside the fit (the 2D and 3D
 * markers, the Scenery tab): every bit of track not forced into a tunnel or an open cut, with the
 * water held below the deck there. The fit uses the same rule on its own sample points.
 */
export function bridgeCaps(cat: Catalog, wps: WorldPiece[], p: FitParams, tunnels: TunnelObject[] = [], bridges: BridgeObject[] = [], rise: RiseProfile = flatRise(wps), floor = 2): TrackPins {
  bridges = trackBridgeObjects(bridges);
  const lv = levelsFor(cat, p), points: Vec2[] = [], levels: number[] = [];
  wps.forEach((wp, k) => {
    const sec = wp.placed.section;
    if (sec === 'tunnel' || sec === 'cut') return;
    wp.paths.forEach((seg, pi) => {
      const s = sampleSeg(seg, 4);
      s.forEach((q, i) => {
        if (tunnels.some((t) => insideTunnel(t, q.x, q.y) <= 1)) return;
        points.push([q.x, q.y]);
        levels.push(Math.max(floor, capLevel(cat, p, lv, bridges, q.x, q.y) + riseOnPath(rise, k, pi, i / Math.max(1, s.length - 1))));
      });
    });
  });
  return { points, halfWidth: lv.deckHalfWidth + 2, level: underDeckFor(cat, p, lv, bridgeStyleOf(p)), levels };
}

/** The style of the bridge at a point: a bridge object covering it, else the default. */
export function styleAt(p: FitParams, bridges: BridgeObject[], x: number, y: number): BridgeStyle {
  const b = bridges.find((o) => insideBridge(o, x, y) <= 1);
  return bridgeStyleOf(p, b?.style);
}

/** Highest the water may be under a bridge at a point (at the formation height). */
function capLevel(cat: Catalog, p: FitParams, lv: Levels, bridges: BridgeObject[], x: number, y: number): number {
  return underDeckFor(cat, p, lv, styleAt(p, bridges, x, y));
}

/** Sample graph: nodes along each path, joined to neighbours and to coincident nodes of other paths. */
export function buildGraph(wps: WorldPiece[], step: number) {
  const nodes: { x: number; y: number; h: number; piece: number; path: number; t: number }[] = [];
  const adj: { to: number; w: number }[][] = [];
  const centrelines: Vec2[][] = [];
  const lineNodes: number[][] = [];
  const endNodes: number[] = [];
  wps.forEach((wp, pi) => {
    wp.paths.forEach((seg, path) => {
      const s = sampleSeg(seg, step);
      const line: Vec2[] = [];
      const ids: number[] = [];
      let prev = -1;
      s.forEach((p, k) => {
        const id = nodes.length;
        nodes.push({ x: p.x, y: p.y, h: p.h, piece: pi, path, t: k / Math.max(1, s.length - 1) });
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
    });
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
/** `floor`: the print's minimum floor; nothing the fit cuts goes below it (beds and the ground under bridges give way). */
export function fitTerrain(cat: Catalog, srcIn: HeightGrid, wps: WorldPiece[], p: FitParams, tunnels: TunnelObject[] = [], areas: Area[] = [], bridges: BridgeObject[] = [], floor = 2): FitResult {
  // (bridges placed on roads and paths are the scenery's; the track only sees its own)
  const placedOnRoads = roadBridgeObjects(bridges);
  bridges = trackBridgeObjects(bridges);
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
  // The grade: how far the track rises above the formation height at each node (0 everywhere at 0 %).
  const rise = trackRise(cat, wps, srcIn, p, tunnels, bridges, areas);
  const nodeRise = nodes.map((n) => riseOnPath(rise, n.piece, n.path, n.t));
  const flatHalfR = halfRoad + p.shoulder;
  const rg = riseGrid(rise, wps, srcIn, flatHalfR, Math.max(10, p.bankBlend ?? defaultBankBlend(cat)));
  const R = rg.h;
  const pinsFor = (open: (i: number) => boolean): TrackPins => {
    const idx = nodes.map((_, i) => i).filter(open);
    return { points: idx.map((i) => [nodes[i].x, nodes[i].y] as Vec2), halfWidth: halfRoad + p.shoulder, level: lv.formation, levels: idx.map((i) => lv.formation + nodeRise[i]) };
  };
  const pins = pinsFor((i) => !forcedTunnel(i) && sample(srcIn, nodes[i].x, nodes[i].y) < lv.boreTop + p.roofMin + nodeRise[i]);
  // Tunnel track, with the height its roof needs: roads, paths and plots stay above it (they rise over
  // a tunnel rather than cutting into its roof). Before the fit only the forced tunnels are known.
  // (the cover held round a tunnel after the fit: the roof's need across the portal wing, falling away
  // at the bank angle beyond; see portalHold)
  const roofsFor = (inTunnel: (i: number) => boolean): Roofs => {
    const idx = nodes.map((_, i) => i).filter(inTunnel);
    return {
      points: idx.map((i) => [nodes[i].x, nodes[i].y] as Vec2), halfWidth: lv.boreHalfWidth + p.roofMin + 4, slope: Math.tan((p.bankAngle * Math.PI) / 180),
      level: lv.boreTop + p.roofMin, levels: idx.map((i) => lv.boreTop + p.roofMin + nodeRise[i]),
    };
  };
  // Water the track may bridge (all track not forced into a tunnel or an open cut) is held below the
  // deck. The same caps are used after the fit, so the river's levels don't change between the two.
  const section = (i: number) => wps[nodes[i].piece].placed.section;
  const capIdx = nodes.map((_, i) => i).filter((i) => !forcedTunnel(i) && section(i) !== 'cut');
  const caps: TrackPins = {
    points: capIdx.map((i) => [nodes[i].x, nodes[i].y] as Vec2), halfWidth: lv.deckHalfWidth + 2, level: underDeckFor(cat, p, lv, bridgeStyleOf(p)),
    levels: capIdx.map((i) => Math.max(floor, capLevel(cat, p, lv, bridges, nodes[i].x, nodes[i].y) + nodeRise[i])),
  };
  // the track a road's bridge keeps its deck off: its bed (or its own bridge's deck), unless the road
  // passes high enough over the trains
  const clearOf = (open: (i: number) => boolean): TrackClear => ({ pins: [{ ...pinsFor(open), halfWidth: Math.max(halfRoad + p.shoulder, lv.deckHalfWidth + 2) }], gauge: lv.clearanceTop - lv.formation });
  // the natural ground's fine texture, kept on scenery banks before and after the fit
  const detailIn = areas.length ? groundDetail(srcIn) : undefined;
  const roadBridgeSizes = (() => { const b = bridgeSettings(cat, p); return { deck: b.deck, clearance: b.clearance, bearing: b.bearing, parapet: b.parapet, parapetHeight: b.parapetHeight, span: b.span, pier: b.pier, style: bridgeStyleOf(p), girderDepth: b.girderDepth }; })();
  let src = areas.length ? applyAreas(srcIn, areas, areaBlend, cat.ratio, p.bankAngle, srcIn, pins, undefined, caps, detailIn, { bridge: roadBridgeSizes, floor, placed: placedOnRoads, roofs: roofsFor(forcedTunnel), track: clearOf((i) => !forcedTunnel(i)) }) : srcIn;
  const needForTunnel = lv.boreTop + p.roofMin;

  // ground under each node: highest point across the roadbed width
  const ground = nodes.map((n) => {
    const nx = -Math.sin((n.h * Math.PI) / 180), ny = Math.cos((n.h * Math.PI) / 180);
    let g = -Infinity;
    for (const o of [-lv.boreHalfWidth, 0, lv.boreHalfWidth]) g = Math.max(g, sample(src, n.x + nx * o, n.y + ny * o));
    return g;
  });
  let tunnel = ground.map((g, i) => g >= needForTunnel + nodeRise[i]);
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

  // Bridges: track over water (rivers and lakes), plus a run-up at each end long enough for the
  // abutment's bank to reach down to the water, and anything forced (bridge objects, piece overrides).
  // Bridges win over tunnels the ground alone would make, but not over forced tunnels or cuts.
  const tanA0 = Math.tan((p.bankAngle * Math.PI) / 180);
  const flatHalf0 = halfRoad + p.shoulder;
  const waters = areas.filter((a) => isWater(a) && a.pts.length >= (a.shape === 'path' ? 2 : 3)).map((a) => isRiver(a)
    ? { line: roadLine(a, cat.ratio), half: areaCorridor(a, cat.ratio).road / 2, poly: null as Vec2[] | null }
    : { line: null as Vec2[] | null, half: 0, poly: areaPath(a) });
  const wetAt = (x: number, y: number) => waters.some((w) => {
    if (w.poly) return pointIn(w.poly, x, y);
    const pr = projectOnPolyline(w.line!, x, y);
    return pr.beyond <= 0 && Math.abs(pr.lateral) <= w.half;
  });
  const wet = nodes.map((n) => waters.length > 0 && wetAt(n.x, n.y));
  const forcedBridge = nodes.map((n, i) => section(i) === 'bridge' || bridges.some((b) => insideBridge(b, n.x, n.y) <= 1));
  const abut = flatHalf0 + Math.max(0, lv.formation - underDeckFor(cat, p, lv, bridgeStyleOf(p))) / Math.max(tanA0, 0.05);
  let bridge = dilate(adj, wet, abut).map((b, i) => (b && !(forced[i] && section(i) !== 'bridge')) || forcedBridge[i]);
  // a short stretch of ground between two bridges joins them
  if (bridge.some(Boolean)) {
    const gap = Math.max(p.minCut, 2 * abut) / 2;
    const closed = erodeSet(adj, dilate(adj, bridge, gap), gap);
    bridge = closed.map((b, i) => b && (bridge[i] || !forced[i]));
  }
  nodes.forEach((_, i) => { if (bridge[i]) { tunnel[i] = false; forced[i] = forced[i] || forcedBridge[i]; } });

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
  const needIdx = nodes.map((_, i) => i).filter((i) => tunnel[i] && forced[i] && ground[i] < needForTunnel + nodeRise[i] + 1);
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
    // The mountain lifts the ground that's already there instead of replacing it, so the hills' own
    // ridges and texture carry on up the mountain with no seam at its foot. The lift is the least
    // that reaches the mountain profile everywhere (`need`), spread out with a max filter and then
    // smoothed with two box blurs of half its radius: that order keeps the result at or above `need`
    // (each blurred point averages values that are all at least the need there), so the bore always
    // keeps its roof, while the lift itself has no creases.
    const need = new Float32Array(src.h.length);
    let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
    for (let j = 0; j < src.ny; j++) for (let i = 0; i < src.nx; i++) {
      const idx = j * src.nx + i, m = mtn[idx];
      if (m === -Infinity) continue;
      const v = Math.max(0, (isCore[idx] ? Math.max(m, top) : m) + R[idx] - src.h[idx]);
      if (v <= 0) continue;
      need[idx] = v;
      i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
    }
    if (i0 <= i1) {
      const r = Math.max(2, Math.round(Math.max(10, Math.min(60, span * 0.3)) / src.cell));
      const pad = 4 * r + 1; // the lift reaches 4r past the need (2r max filter, 2 × r blur)
      const win = { i0: Math.max(0, i0 - pad), i1: Math.min(src.nx - 1, i1 + pad), j0: Math.max(0, j0 - pad), j1: Math.min(src.ny - 1, j1 + pad) };
      const lift = smoothLift(need, src.nx, win, r);
      // a little extra rock where the lift is big, only ever upwards (so the roof is never thinned)
      const n1 = makeNoise2(9173), n2 = makeNoise2(4211);
      for (let j = win.j0; j <= win.j1; j++) for (let i = win.i0; i <= win.i1; i++) {
        const idx = j * src.nx + i, L = lift[idx];
        if (L <= 0) continue;
        const x = src.x0 + i * src.cell, y = src.y0 + j * src.cell;
        const rough = 0.6 * n1(x / 90, y / 90) + 0.4 * n2(x / 35, y / 35); // about -1..1
        src.h[idx] += L * (1 + 0.12 * (rough * 0.5 + 0.5));
      }
    }
  }

  const samples: TrackSample[] = nodes.map((n, i) => ({
    x: n.x, y: n.y, h: n.h, piece: n.piece, z: nodeRise[i], ground: ground[i], kind: tunnel[i] ? 'tunnel' : bridge[i] ? 'bridge' : 'cut', forced: forced[i],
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

  // bridge runs, each with its deck (the span plus a bearing onto the ground at each end)
  const bs = bridgeSettings(cat, p);
  const bridgeRuns: BridgeRun[] = [];
  const seenB = new Uint8Array(nodes.length);
  for (let s0 = 0; s0 < nodes.length; s0++) {
    if (!bridge[s0] || seenB[s0]) continue;
    const comp: number[] = [], stack = [s0]; seenB[s0] = 1;
    while (stack.length) {
      const n = stack.pop()!; comp.push(n);
      for (const e of adj[n]) if (bridge[e.to] && !seenB[e.to]) { seenB[e.to] = 1; stack.push(e.to); }
    }
    let length = 0;
    for (const n of comp) for (const e of adj[n]) if (bridge[e.to]) length += e.w / 2;
    const src0 = nodes.map(() => false); for (const n of comp) src0[n] = true;
    const dd = geodesic(adj, src0);
    const deck = chainLines(runsOf((i) => dd[i] <= bs.bearing + 1e-6 && !tunnel[i]).filter((l) => l.length > 1));
    // the style of a bridge object over any of it, else the default
    const own = bridges.find((o) => comp.some((n) => insideBridge(o, nodes[n].x, nodes[n].y) <= 1));
    const style = bridgeStyleOf(p, own?.style);
    const deckRise = deck.map((line) => line.map((q) => sample(rg as unknown as HeightGrid, q[0], q[1])));
    bridgeRuns.push({ samples: comp, length, deck, piers: piersFor(deck, length, bs.span, bs.bearing), water: comp.some((n) => wet[n]), style, deckRise });
  }
  const bridgeLines = runsOf((i) => bridge[i]).filter((l) => l.length > 1);
  // the bridge track of each style (the ground under a girder bridge sits lower)
  const styleOfNode = new Map<number, BridgeStyle>();
  for (const b of bridgeRuns) for (const n of b.samples) styleOfNode.set(n, b.style);
  const bridgeStyles = [...new Set(bridgeRuns.map((b) => b.style))];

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
  const bankReach = flatHalf + 1.5 * r + Math.max(maxH - lv.formation, lv.formation + rg.max) / Math.max(tanA, 0.05) + out.cell * 2;
  // (plus r: the rounded hold near the formation reaches a little further)
  const tunnelReach = portalWing + Math.max(0, needForTunnel - lv.formation) / Math.max(tanA, 0.05) + r + 2 * out.cell;
  const best = distanceField(out, runsOf((i) => !tunnel[i] && !bridge[i]), [], bankReach);
  const bestTunnel = distanceField(out, runsOf((i) => tunnel[i]), [], tunnelReach);
  // Under a bridge the ground (or water) stays at least the clearance below the deck, across the
  // deck's width, with banks rising away at the bank angle. Where the bridge meets open track the
  // ground steps up to the formation: the abutment.
  const bridgeHalf = lv.deckHalfWidth + 1;
  const bridgeReach = bridgeHalf + 1.5 * r + Math.max(0, maxH - lv.underDeck + styleDepth(cat, p, 'girder')) / Math.max(tanA, 0.05) + out.cell * 2;
  // one distance field per style in use; the cap under the deck is the lowest of them
  const N0 = out.h.length;
  let bestBridge: Float32Array | null = null;
  const capA = new Float32Array(N0).fill(NaN), capBase = new Float32Array(N0).fill(NaN);
  for (const st of bridgeStyles) {
    const lines = runsOf((i) => bridge[i] && styleOfNode.get(i) === st).filter((l) => l.length > 1);
    if (!lines.length) continue;
    const dS = distanceField(out, lines, [], bridgeReach), ud = underDeckFor(cat, p, lv, st);
    if (!bestBridge) bestBridge = new Float32Array(N0).fill(Infinity);
    for (let k = 0; k < N0; k++) {
      const d = dS[k];
      if (!Number.isFinite(d)) continue;
      if (d < bestBridge[k]) bestBridge[k] = d;
      // (never below the floor: with too little room under a deck the clearance gives way, and the build warns)
      const c = Math.max(floor, ud + R[k] + bankRise(d - bridgeHalf) * tanA);
      if (!(capA[k] <= c)) { capA[k] = c; capBase[k] = ud + R[k]; }
    }
  }
  // Banks keep the ground's own fine texture: each limit below is applied both to the ground and to
  // a blurred copy of it, and away from the track the result is the clamped blurred ground plus the
  // detail taken out by the blur. Near the track (within the fade) the plain clamp wins, so the
  // shoulders, the clearance and the ground under a deck are exactly as before. Ground no limit
  // touches comes out unchanged either way.
  const detail = groundDetail(src);
  const fade = Math.max(10, r);
  const texture = (beyond: number) => smooth01((beyond - 2) / fade);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  /**
   * How high the ground may stay near a tunnel (d = distance to open track, dT to tunnel track): the
   * height the tunnel needs, falling away at the bank angle beyond the portal wing. It only holds in
   * front of the portal: behind the portal's face (where the open track is nearer than the tunnel)
   * it drops away steeply, so where the approach curves along the mountain the cut banks rise from
   * the shoulder instead of leaving a tall wall beside the track.
   */
  const portalHold = (d: number, dT: number, Rk = 0) => Number.isFinite(dT)
    ? needForTunnel + Rk - Math.max(0, dT - portalWing) * tanA - Math.max(0, dT - d) * 3 * tanA
    : -Infinity;
  /** The open track's upper and lower limits at a cell (d = distance to open track, dT to tunnel track). */
  const limitsAt = (d: number, dT: number, F: number) => {
    const rise = bankRise(d - flatHalf) * tanA;
    // Upper limit: the cut's banks climb away from open track at the bank angle. Near a tunnel the
    // base of that climb is raised to the height the tunnel needs (falling away from the tunnel's
    // sides at the same angle), so the surface is continuous: a portal face only as tall as needed,
    // wing slopes either side, and the mountain rising straight away behind it instead of a cliff
    // or a flat shelf.
    const protect = portalHold(d, dT, F - lv.formation);
    // (rounded away from the track: a hard maximum leaves a V-shaped valley where the two meet)
    const kp = r * tanA * texture(d - flatHalf);
    const base = kp > 1e-6 ? smoothMax(F, protect, kp) : Math.max(F, protect);
    return { upper: base + rise, lower: dT < d ? -Infinity : F - rise };
  };
  /**
   * How much to round where the ground meets a limit surface, 0–1. A smooth minimum always dips below
   * both surfaces where they're close; where the hillside runs nearly parallel to a bank they stay
   * close over a wide band, and the dip shows as a trench along the top of the bank. The crease a hard
   * minimum would leave is only as sharp as the surfaces' slopes differ, so round in proportion.
   */
  const nx = out.nx, ny = out.ny, cellW = out.cell;
  /** Ground slope at a cell (central differences of the blurred ground, one-sided at the edges). */
  let gsx = 0, gsy = 0;
  const groundSlope = (idx: number) => {
    const i = idx % nx, j = (idx - i) / nx, at = (k: number) => src.h[k] - detail[k];
    gsx = i > 0 && i < nx - 1 ? (at(idx + 1) - at(idx - 1)) / (2 * cellW) : i > 0 ? (at(idx) - at(idx - 1)) / cellW : (at(idx + 1) - at(idx)) / cellW;
    gsy = j > 0 && j < ny - 1 ? (at(idx + nx) - at(idx - nx)) / (2 * cellW) : j > 0 ? (at(idx) - at(idx - nx)) / cellW : (at(idx + nx) - at(idx)) / cellW;
  };
  /**
   * Rounding factor between the ground (slope gsx, gsy) and a limit surface `a` at a cell. One-sided
   * slopes of the surface are used, taking the side that differs most, so a ridge in the surface
   * (where a central difference would read as flat) doesn't change the rounding on one row of cells.
   */
  const sideDiff = (a: Float32Array, k: number, c: number, sgn: number, gv: number) => { const v = a[k]; return v === v && v !== Infinity && v !== -Infinity ? Math.abs(gv - (sgn * (v - c)) / cellW) : 0; };
  const roundAt = (a: Float32Array, idx: number) => {
    const i = idx % nx, j = (idx - i) / nx, c = a[idx];
    if (!Number.isFinite(c)) return 1;
    const ex = Math.max(i > 0 ? sideDiff(a, idx - 1, c, -1, gsx) : 0, i < nx - 1 ? sideDiff(a, idx + 1, c, 1, gsx) : 0);
    const ey = Math.max(j > 0 ? sideDiff(a, idx - nx, c, -1, gsy) : 0, j < ny - 1 ? sideDiff(a, idx + nx, c, 1, gsy) : 0);
    return Math.min(1, Math.hypot(ex, ey) / Math.max(tanA, 0.1));
  };
  let slopedAt = -1;
  const slope = (idx: number) => { if (slopedAt !== idx) { groundSlope(idx); slopedAt = idx; } };
  /** The open track's limits on a height `v` (ku, kl scale the rounding at the upper and lower limit). */
  const clampOpen = (v: number, d: number, dT: number, upper: number, lower: number, F: number, ku = 1, kl = 1): number => {
    const onTunnelSide = dT < d;
    if (d <= flatHalf && !onTunnelSide) return F;
    if (r <= 0) return Math.min(Math.max(v, lower), upper);
    // Blend width shrinks near the foot, where the cut and fill limits meet, so the shoulder
    // edge stays exactly at the formation instead of picking up a dimple.
    const k = Math.min(r * tanA, (upper - lower) / 2), kL = k * kl, kU = k * ku;
    const w = kL > 1e-6 ? smoothMax(v, lower, kL) : Math.max(v, lower);
    return kU > 1e-6 ? smoothMin(w, upper, kU) : Math.min(w, upper);
  };
  const clampBridge = (v: number, idx: number, kc = 1): number => {
    const cap = capA[idx], k = r > 0 ? Math.min(r * tanA, Math.max(0, cap - capBase[idx]) + 1) * kc : 0;
    return k > 1e-6 ? smoothMin(v, cap, k) : Math.min(v, cap);
  };
  // the limit surfaces, worked out once per cell so their slopes are cheap to read
  const N = out.h.length;
  const upperA = new Float32Array(N).fill(NaN), lowerA = new Float32Array(N).fill(NaN);
  for (let k = 0; k < N; k++) {
    if (best[k] !== Infinity) { const l = limitsAt(best[k], bestTunnel[k], lv.formation + R[k]); upperA[k] = l.upper; lowerA[k] = l.lower; }
  }
  /**
   * How much the bridge's rules apply rather than the open track's: 1 nearer the bridge, 0 nearer
   * open track. Crisp across the track bed (the abutment face), widening further out so the two
   * sets of banks merge instead of meeting along a straight line.
   */
  const bridgeWeight = (d: number, dB: number) => {
    if (!Number.isFinite(dB)) return 0;
    if (!Number.isFinite(d)) return 1;
    const width = Math.max(out.cell, Math.min(2 * r, 0.8 * Math.max(0, Math.min(d, dB) - flatHalf)));
    return smooth01((d - dB) / width + 0.5);
  };
  for (let idx = 0; idx < out.h.length; idx++) {
    const d = best[idx]; // distance to the nearest open-cut track
    const dB = bestBridge ? bestBridge[idx] : Infinity;
    if (!Number.isFinite(d) && !Number.isFinite(dB)) continue;
    const dT = bestTunnel[idx]; // distance to the nearest tunnel track
    const g = src.h[idx], det = detail[idx], base = g - det;
    // the rounding only matters where the ground comes within the blend width of a limit
    const kMax = r * tanA, hiV = Math.max(g, base), loV = Math.min(g, base);
    slopedAt = -1;
    let hOpen = g;
    if (Number.isFinite(d)) {
      const up = upperA[idx], lo = lowerA[idx];
      let ku = 1, kl = 1;
      if (r > 0 && d > flatHalf && up - hiV < kMax) { slope(idx); ku = roundAt(upperA, idx); }
      if (r > 0 && d > flatHalf && !(dT < d) && loV - lo < kMax) { slope(idx); kl = roundAt(lowerA, idx); }
      const F = lv.formation + R[idx];
      hOpen = mix(clampOpen(g, d, dT, up, lo, F, ku, kl), clampOpen(base, d, dT, up, lo, F, ku, kl) + det, texture(d - flatHalf));
    }
    const wB = bridgeWeight(d, dB);
    if (wB <= 0) { out.h[idx] = hOpen; continue; }
    let kc = 1;
    if (r > 0 && capA[idx] - hiV < kMax) { slope(idx); kc = roundAt(capA, idx); }
    const hBridge = mix(clampBridge(g, idx, kc), clampBridge(base, idx, kc) + det, texture(dB - bridgeHalf));
    // (the rounding where banks meet the ground can dip a hair below the cap: never below the floor)
    out.h[idx] = Math.max(Math.min(floor, hOpen), mix(hOpen, hBridge, wB));
  }
  // Re-level the scenery areas over the fitted ground so the track's cut banks don't slice through a
  // road or plot further out. The track bed and shoulders always stay as fitted, and the ground over
  // a tunnel never drops below what the tunnel's roof needs.
  const roadGrades: RoadGrade[] = [], riversHeld: RiverHeld[] = [];
  const roadBridges: RoadBridge[] = [], bridgeClashes: BridgeClash[] = [];
  if (areas.length) {
    const re = applyAreas(out, areas, areaBlend, cat.ratio, p.bankAngle, srcIn, pinsFor((i) => !tunnel[i] && !bridge[i]), roadGrades, caps, detailIn, { bridge: roadBridgeSizes, bridgesOut: roadBridges, heldOut: riversHeld, floor, placed: placedOnRoads, roofs: roofsFor((i) => tunnel[i]), track: clearOf((i) => !tunnel[i]), clashOut: bridgeClashes });
    for (let idx = 0; idx < out.h.length; idx++) {
      if (re.h[idx] === out.h[idx]) continue;
      const d = best[idx], dT = bestTunnel[idx], dB = bestBridge ? bestBridge[idx] : Infinity;
      // (over a tunnel the bed is underground: scenery may reshape the ground there, but never below
      // the roof's need; skipping it left a wall of mountain across a road over the bore)
      if (d <= flatHalf + out.cell && !(dT < d)) continue;
      // Beyond the portal wing the mountain's flank is only its shape, not the bore's cover: a road,
      // river or plot may cut into it, leaving a steep face up to the wing (three times the bank
      // angle's slope) instead of the flank held over it as a wall.
      const roof = Number.isFinite(dT) ? needForTunnel + R[idx] - Math.max(0, dT - portalWing) * 3 * tanA - Math.max(0, dT - d) * 3 * tanA : -Infinity;
      const wB = bridgeWeight(d, dB);
      out.h[idx] = wB > 0 ? mix(Math.max(re.h[idx], roof), Math.min(re.h[idx], capA[idx]), wB) : Math.max(re.h[idx], roof);
    }
  }
  return { grid: out, samples, runs, levels: lv, centrelines, tunnelLines, bridgeLines, bridges: bridgeRuns, roadGrades, riversHeld, roadBridges, bridgeClashes, rise, riseGrid: rg };
}

function pointIn(poly: Vec2[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/**
 * Join polylines that meet end to end (within 1 mm) into longer ones, so a bridge that spans a track
 * joint gets one deck line. Where the track branches, the branches stay separate lines.
 */
export function chainLines(lines: Vec2[][]): Vec2[][] {
  const left = lines.map((l) => l.slice());
  const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1;
  const out: Vec2[][] = [];
  while (left.length) {
    let cur = left.shift()!;
    for (let grew = true; grew;) {
      grew = false;
      for (let k = 0; k < left.length; k++) {
        const l = left[k], a = cur[0], b = cur[cur.length - 1];
        // only chain where exactly one other line meets this end (not at a turnout's fork)
        const meets = (p: Vec2) => left.filter((m) => near(m[0], p) || near(m[m.length - 1], p)).length === 1;
        if (near(b, l[0]) && meets(b)) cur = [...cur, ...l.slice(1)];
        else if (near(b, l[l.length - 1]) && meets(b)) cur = [...cur, ...l.slice(0, -1).reverse()];
        else if (near(a, l[l.length - 1]) && meets(a)) cur = [...l.slice(0, -1), ...cur];
        else if (near(a, l[0]) && meets(a)) cur = [...l.slice(1).reverse(), ...cur];
        else continue;
        left.splice(k, 1); grew = true; break;
      }
    }
    out.push(cur);
  }
  return out;
}

/** Point and heading at arc length `at` along a polyline. */
export function poseAlong(line: Vec2[], at: number): Pose {
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (acc + L >= at || i === line.length - 1) {
      const t = Math.max(0, Math.min(1, (at - acc) / (L || 1)));
      return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, h: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI };
    }
    acc += L;
  }
  return { x: line[0][0], y: line[0][1], h: 0 };
}

/** Piers for a bridge longer than `span`: evenly spaced along each deck line, between the bearings. */
function piersFor(deck: Vec2[][], length: number, span: number, bearing: number): Pose[] {
  if (length <= span) return [];
  const out: Pose[] = [];
  for (const line of deck) {
    let L = 0;
    for (let i = 1; i < line.length; i++) L += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    const inner = L - 2 * bearing;
    if (inner <= span) continue;
    const n = Math.ceil(inner / span);
    for (let k = 1; k < n; k++) out.push(poseAlong(line, bearing + (inner * k) / n));
  }
  return out;
}

/**
 * Smooth lift over a window of a grid: a square max filter of radius 2r, then two square box blurs of
 * radius r. The result is never below `need` (see the note where it's used) and has no creases.
 */
export function smoothLift(need: Float32Array, nx: number, w: { i0: number; i1: number; j0: number; j1: number }, r: number): Float32Array {
  const out = new Float32Array(need.length);
  const W = w.i1 - w.i0 + 1, H = w.j1 - w.j0 + 1;
  const a = new Float32Array(W * H), b = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) a[j * W + i] = need[(w.j0 + j) * nx + w.i0 + i];
  const pass = (src: Float32Array, dst: Float32Array, horiz: boolean, rad: number, op: 'max' | 'mean') => linePass(src, dst, W, H, horiz, rad, op);
  pass(a, b, true, 2 * r, 'max'); pass(b, a, false, 2 * r, 'max');
  for (let k = 0; k < 2; k++) { pass(a, b, true, r, 'mean'); pass(b, a, false, r, 'mean'); }
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) out[(w.j0 + j) * nx + w.i0 + i] = a[j * W + i];
  return out;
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
