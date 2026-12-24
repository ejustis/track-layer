import type { ManifoldToplevel, Manifold, CrossSection } from 'manifold-3d';
import { Area } from '../scenery/areas';
import { Vec2, Vec3, Polygon, bbox, pointInRings } from '../core';
import { getCatalog, Scale } from '../catalog/catalog';
import { Layout, worldPieces, railJoints } from '../track/layout';
import { HeightGrid, sample, erode, gridRange, makeGrid } from '../terrain/heightgrid';
import { fitTerrain, FitParams, FitResult, TunnelObject, BridgeObject, bridgeSettings, underDeckFor } from '../terrain/fit';
import { distanceField } from '../terrain/distance';
import { riseAt, MAX_JOINT_BREAK } from '../terrain/grade';
import { trackBridges, roadBridgesStyled, deckPieces, deckHulls, supportHulls, pocketHulls, STYLE_NAMES, StyledBridge, Hull, cumLength, frameAt } from './bridgestyles';
import { time } from '../perf';
import { sparseVolumes } from './filament';
import { computeTiling, Printer, Tiling, AvoidPoint, Tile } from './tiling';
import { heightfieldSolid, heightfieldSolidAdaptive, corridor, toTriMesh, TriMesh, manifoldFromTriMesh, disc, extrudeBetween } from '../geometry/mesh';
import type { PrintSettings, JointSettings, FixingSettings, LidSettings, PlacedModel } from '../project/types';
import type { BoardHole } from '../board/board';
import {
  Cutters, emptyCutters, FeatureCtx, planJoints, jointCutters, jointExtra, jointHardware, JointFeature,
  planFixings, fixingCutters, fixingHardware, FixingFeature, HardwareItem,
} from '../hardware/hardware';
import { textPolys, textWidth, northArrow } from '../hardware/font';
import { flatCeilingCavity, DEFAULT_CAVITY_CELL } from './cavity';

export interface BuildInput {
  scale: Scale;
  layout: Layout;
  tunnels?: TunnelObject[];
  bridges?: BridgeObject[];
  areas?: Area[];
  board: Polygon[];
  boardHoles: BoardHole[];
  terrain: HeightGrid;
  fit: FitParams;
  printer: Printer;
  print: PrintSettings;
  joints: JointSettings;
  fixing: FixingSettings;
  lids: LidSettings;
  models: PlacedModel[];
  meshes: Record<string, TriMesh>;
  onlyTiles?: string[];
  previewOnly?: boolean; // stop after fit + tiling (fast)
  skipGlobalParts?: boolean;
  tileShard?: { k: number; n: number };
  /**
   * Test-fit build: just a strip either side of the seam between two neighbouring tiles, solid
   * (no hollowing, lids or labels) and optionally cut off at a height, so the track seat, seam gap
   * and joints can be checked with a short print before printing the real tiles.
   */
  testFit?: { a: string; b: string; depth: number; capHeight: number | null }; // parallel builds: build every n-th tile starting at k // parallel builds: only one worker emits separate models, pins, portals and templates
}

export type PartKind = 'tile' | 'lid' | 'layer' | 'model' | 'pin' | 'portal' | 'template' | 'test' | 'bridge';

export interface Part {
  name: string;
  kind: PartKind;
  tile?: string;
  mesh: TriMesh;
  /** world-space bounds before the part was moved to the print origin */
  world: { min: Vec3; max: Vec3 };
  offset: Vec3;   // translation applied to move the part to the print origin
  size: Vec3;
  fits: boolean;
  qty: number;
  overhangArea: number;
  /** solid volume of one copy, and how much of it a slicer fills with sparse infill for each perimeter
   *  thickness in SKINS (mm³), for the filament estimate */
  volume: number;
  sparse: number[];
  notes: string[];
}

export interface BuildOutput {
  parts: Part[];
  tiling: Tiling;
  fit: Pick<FitResult, 'runs' | 'levels' | 'samples' | 'centrelines' | 'tunnelLines' | 'bridgeLines' | 'bridges' | 'roadGrades' | 'riversHeld' | 'bridgeClashes' | 'roadBridges' | 'rise' | 'riseGrid'>;
  fittedGrid: HeightGrid;
  joints: JointFeature[];
  fixings: FixingFeature[];
  hardware: HardwareItem[];
  lidTiles: string[];
  separateModels: { name: string; at: Vec2 }[];
  warnings: string[];
  /** Warnings that belong somewhere on the board, highlighted there in the 2D plan and 3D view. */
  placedWarnings: PlacedWarning[];
  testFit?: { a: string; b: string; depth: number; capZ: number | null; seamLength: number };
}

export type Progress = (msg: string, frac: number) => void;

/**
 * One pipeline stage, evaluated immediately. Manifold builds a lazy CSG tree; evaluating it stage
 * by stage measured ~40% faster than letting a tile's whole tree evaluate at the end, and it lets
 * ?perf attribute time to stages.
 */
function stage<T extends { numTri(): number } | null>(label: string, fn: () => T): T {
  return time(label, () => { const m = fn(); m?.numTri(); return m; });
}

/** Split polylines into consecutive pieces about `step` mm long. */
function resample(line: Vec2[], step: number): { a: Vec2; b: Vec2 }[] {
  const pts = densify([line], step);
  const out: { a: Vec2; b: Vec2 }[] = [];
  for (let k = 0; k + 1 < pts.length; k++) if (Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]) > 1e-6) out.push({ a: pts[k], b: pts[k + 1] });
  return out;
}

function densify(lines: Vec2[][], step: number): Vec2[] {
  const out: Vec2[] = [];
  for (const l of lines) for (let k = 0; k + 1 < l.length; k++) {
    const [a, b] = [l[k], l[k + 1]];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let s = 0; s < n; s++) out.push([a[0] + ((b[0] - a[0]) * s) / n, a[1] + ((b[1] - a[1]) * s) / n]);
    if (k + 2 === l.length) out.push(b);
  }
  return out;
}

class Spatial {
  private cells = new Map<string, Vec2[]>();
  constructor(pts: Vec2[], private size = 50) {
    for (const p of pts) {
      const k = this.key(p[0], p[1]);
      const a = this.cells.get(k); if (a) a.push(p); else this.cells.set(k, [p]);
    }
  }
  private key(x: number, y: number) { return `${Math.floor(x / this.size)},${Math.floor(y / this.size)}`; }
  nearest(p: Vec2, maxR: number): number {
    let best = Infinity;
    const n = Math.ceil(maxR / this.size);
    const cx = Math.floor(p[0] / this.size), cy = Math.floor(p[1] / this.size);
    for (let i = cx - n; i <= cx + n; i++) for (let j = cy - n; j <= cy + n; j++) {
      for (const q of this.cells.get(`${i},${j}`) ?? []) best = Math.min(best, Math.hypot(q[0] - p[0], q[1] - p[1]));
    }
    return best;
  }
}

function rasterCap(g: HeightGrid, c: Float32Array, polys: Polygon[], maxZ: number) {
  if (!polys.length) return;
  const b = bbox(polys.flat());
  const i0 = Math.max(0, Math.floor((b.minX - g.x0) / g.cell)), i1 = Math.min(g.nx - 1, Math.ceil((b.maxX - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((b.minY - g.y0) / g.cell)), j1 = Math.min(g.ny - 1, Math.ceil((b.maxY - g.y0) / g.cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (pointInRings([g.x0 + i * g.cell, g.y0 + j * g.cell], polys)) c[j * g.nx + i] = Math.min(c[j * g.nx + i], maxZ);
  }
}

function polysOf(cs: CrossSection): Polygon[] {
  return cs.toPolygons().map((r) => r.map((p) => [p[0], p[1]] as Vec2));
}

/** Build the solid for one placed model in world coordinates. */
function modelSolid(wasm: ManifoldToplevel, m: PlacedModel, meshes: Record<string, TriMesh>, warnings: string[]): Manifold | null {
  let base: Manifold;
  try {
    if (m.shape === 'box') base = wasm.Manifold.cube(m.size, false).translate([-m.size[0] / 2, -m.size[1] / 2, 0]);
    else if (m.shape === 'cylinder') base = wasm.Manifold.cylinder(m.size[2], m.size[0] / 2, m.size[0] / 2, 48).scale([1, m.size[1] / m.size[0], 1]);
    else if (m.shape === 'wedge') {
      const cs = new wasm.CrossSection([[[-m.size[0] / 2, 0], [m.size[0] / 2, 0], [-m.size[0] / 2, m.size[2]]]]);
      base = cs.extrude(m.size[1]).rotate([90, 0, 0]).translate([0, m.size[1] / 2, 0]);
    } else {
      const tm = m.asset ? meshes[m.asset] : undefined;
      if (!tm) { warnings.push(`Model "${m.name}": mesh missing`); return null; }
      const r = manifoldFromTriMesh(wasm, tm, m.hullFallback);
      if (r.message) warnings.push(`Model "${m.name}": ${r.message}`);
      base = r.manifold;
    }
  } catch (e) { warnings.push(`Model "${m.name}": ${(e as Error).message}`); return null; }
  return base.scale(m.scale).rotate([m.rot[0], 0, 0]).rotate([0, m.rot[1], 0]).rotate([0, 0, m.rot[2]])
    .translate([m.pos[0], m.pos[1], m.pos[2] - m.sink]);
}

function grow(m: Manifold, c: number): Manifold {
  if (c <= 0) return m;
  const b = m.boundingBox();
  const size = [0, 1, 2].map((a) => b.max[a] - b.min[a]);
  const ctr = [0, 1, 2].map((a) => (b.max[a] + b.min[a]) / 2) as Vec3;
  const s = size.map((v) => (v + 2 * c) / Math.max(v, 1e-3)) as Vec3;
  return m.translate([-ctr[0], -ctr[1], -ctr[2]]).scale(s).translate(ctr);
}

function overhangArea(m: Manifold, surfaceIDs: Set<number>): number {
  if (!surfaceIDs.size) return 0;
  const mesh = m.getMesh();
  const np = mesh.numProp, tv = mesh.triVerts, vp = mesh.vertProperties;
  const runIdx = mesh.runIndex, runId = mesh.runOriginalID;
  let area = 0;
  if (!runIdx || !runId) return 0;
  for (let r = 0; r < runId.length; r++) {
    if (!surfaceIDs.has(runId[r])) continue;
    for (let t = runIdx[r]; t < runIdx[r + 1]; t += 3) {
      const a = tv[t] * np, b = tv[t + 1] * np, c = tv[t + 2] * np;
      const ux = vp[b] - vp[a], uy = vp[b + 1] - vp[a + 1], uz = vp[b + 2] - vp[a + 2];
      const vx = vp[c] - vp[a], vy = vp[c + 1] - vp[a + 1], vz = vp[c + 2] - vp[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (l === 0) continue;
      if (nz / l < -Math.SQRT1_2 && Math.min(vp[a + 2], vp[b + 2], vp[c + 2]) > 0.5) area += l / 2;
    }
  }
  return area;
}

/** Where on the board a warning is about: lines (a bridge's deck, a road) and single points (mm). */
export interface Where { lines?: Vec2[][]; points?: Vec2[] }
/** A fit setting change that clears a warning (applied to the project's Fit settings by "Fix"). */
export interface WarningFix { label: string; fit: Partial<FitParams> }
export interface PlacedWarning { text: string; where: Where; fix?: WarningFix }

/**
 * The fix for too little room under a bridge (`low`, the ground's level under it; it needs to be at
 * least `need`): the bridge clearance lowered by the shortfall (to the half millimetre below), or where
 * that would leave under a millimetre, and `raise` allows it (the track's bridges, which rise with the
 * track), the ground level at the track raised by it instead.
 */
function roomFix(clearance: number, formation: number, low: number, need: number, raise: boolean): WarningFix | undefined {
  const short = need - low, c = Math.floor((clearance - short) * 2) / 2;
  if (c >= 1) return { label: `Lower the bridge clearance to ${c} mm`, fit: { bridgeClearance: c } };
  if (!raise) return undefined;
  const f = Math.ceil((formation + short) * 2) / 2;
  return { label: `Raise the ground level at the track to ${f} mm`, fit: { formationHeight: f } };
}

export async function buildParts(wasm: ManifoldToplevel, input: BuildInput, progress: Progress = () => {}): Promise<BuildOutput> {
  const warnings: string[] = [];
  const cat = getCatalog(input.scale);
  const C = cat.constants;
  const { print, printer, joints: J, fixing: FX, lids: LIDS } = input;
  progress('Fitting terrain to track', 0.02);
  const wps = worldPieces(cat, input.layout);
  const fit = time('fitTerrain', () => fitTerrain(cat, input.terrain, wps, input.fit, input.tunnels ?? [], input.areas ?? [], input.bridges ?? [], print.minFloor));
  const lv = fit.levels;
  const grid = fit.grid;
  // a bridge whose underside leaves less room than the floor needs: the water and ground under it can't
  // go low enough, so they stop at the floor and the clearance is less than asked for
  // (one warning for all of them, highlighted on each such bridge)
  const placedWarnings: PlacedWarning[] = [];
  const lowTrack = fit.bridges.map((b) => ({ b, low: underDeckFor(cat, input.fit, lv, b.style) + Math.min(0, ...b.deckRise.flat()) })).filter((x) => x.low < print.minFloor + 1);
  if (lowTrack.length) {
    const { b, low } = lowTrack.reduce((m, x) => (x.low < m.low ? x : m));
    placedWarnings.push({ text: `${roomText(low)} under a ${b.style} bridge${b.water ? ' over water' : ''}${lowTrack.length > 1 ? ` (and ${lowTrack.length - 1} more)` : ''}: the ground and water under it stop at the minimum floor (${print.minFloor} mm), so it has less clearance than set. Raise "Ground level at the track", lower the bridge clearance${b.style === 'girder' ? ', or use a style without girders under the deck' : ''}.`,
      where: { lines: lowTrack.flatMap((x) => x.b.deck) }, fix: roomFix(bridgeSettings(cat, input.fit).clearance, input.fit.formationHeight, low, print.minFloor + 1, true) });
  }
  const lowRoad = (fit.roadBridges ?? []).map((rb) => ({ rb, low: Math.min(...rb.top) - rb.deck - (rb.depth ?? 0) - rb.clearance })).filter((x) => x.low < print.minFloor + 1);
  if (lowRoad.length) {
    const { rb, low } = lowRoad.reduce((m, x) => (x.low < m.low ? x : m));
    placedWarnings.push({ text: `${roomText(low)} under the bridge carrying ${rb.name}${lowRoad.length > 1 ? ` (and ${lowRoad.length - 1} more road bridges)` : ''}: the ground and water under it stop at the minimum floor (${print.minFloor} mm), so it has less clearance than set. Lower the bridge clearance (Fit tab)${rb.style === 'girder' ? ', or give it a style without girders under the deck' : ''}.`,
      where: { lines: lowRoad.map((x) => x.rb.line) }, fix: roomFix(rb.clearance, input.fit.formationHeight, low, print.minFloor + 1, false) });
  }
  if (fit.rise.worstBreak > MAX_JOINT_BREAK + 1e-4) warnings.push(`The track's grade changes by ${(fit.rise.worstBreak * 100).toFixed(1)}% at a rail joint (more than ${(MAX_JOINT_BREAK * 100).toFixed(0)}%); lower the steepest grade or smooth the ground there`);
  const roadHW = C.roadbedWidth / 2;
  const allTrackPts = densify(fit.centrelines, grid.cell);
  const tunnelPts = densify(fit.tunnelLines, grid.cell);
  const trackIndex = new Spatial(allTrackPts);
  const wirePoints = wps.flatMap((w) => w.wirePoints);

  // world solids for models
  const modelInfo = input.models.map((m) => {
    const solid = modelSolid(wasm, m, input.meshes, warnings);
    if (!solid) return null;
    const b = solid.boundingBox();
    const id = solid.originalID();
    return { m, solid, b, id };
  }).filter(Boolean) as { m: PlacedModel; solid: Manifold; b: { min: Vec3; max: Vec3 }; id: number }[];
  for (const mi of modelInfo) {
    const out = [[mi.b.min[0], mi.b.min[1]], [mi.b.max[0], mi.b.min[1]], [mi.b.max[0], mi.b.max[1]], [mi.b.min[0], mi.b.max[1]]].some((p) => !pointInRings(p as Vec2, input.board));
    if (out) warnings.push(`Model "${mi.m.name}" sticks out past the board; it will be clipped`);
    if (mi.m.protectTrack) {
      const c: Vec2 = [(mi.b.min[0] + mi.b.max[0]) / 2, (mi.b.min[1] + mi.b.max[1]) / 2];
      const r = Math.hypot(mi.b.max[0] - mi.b.min[0], mi.b.max[1] - mi.b.min[1]) / 2;
      if (mi.m.mode === 'add' && trackIndex.nearest(c, r + C.clearance.width) < r + C.clearance.width / 2 && mi.b.max[2] > lv.railTop) {
        warnings.push(`Model "${mi.m.name}" comes close to the track; the train clearance will be cut out of it`);
      }
    }
    const minDim = Math.min(...[0, 1, 2].map((a) => mi.b.max[a] - mi.b.min[a]));
    if (minDim < 2 * print.wall) warnings.push(`Model "${mi.m.name}" is thinner than two walls (${minDim.toFixed(1)} mm)`);
  }

  // avoid points for cut lines
  const avoid: AvoidPoint[] = [];
  for (const w of wps) {
    const d = cat.pieces[w.placed.piece];
    if (d.kind === 'turnout' || d.kind === 'crossing') {
      const c = w.ends.reduce((s, e) => [s[0] + e.x / w.ends.length, s[1] + e.y / w.ends.length] as Vec2, [0, 0] as Vec2);
      avoid.push({ p: c, r: d.length * 0.7, w: 10, why: 'turnout' });
    }
  }
  for (const run of fit.runs) for (const p of run.portals) avoid.push({ p: [p.x, p.y], r: 40, w: 10, why: 'portal' });
  // seams through a bridge's abutment would split its deck pocket; through a pier, the pier
  const BS = bridgeSettings(cat, input.fit);
  const styled: StyledBridge[] = [...trackBridges(fit.bridges, lv, BS), ...roadBridgesStyled(fit.roadBridges ?? [], BS)];
  for (const sb of styled) {
    const line = sb.path.line, cum = cumLength(line);
    for (const q of [line[0], line[line.length - 1]]) avoid.push({ p: q, r: 25, w: 8, why: sb.road ? 'road bridge abutment' : 'bridge abutment' });
    // bents and arch piers are close together: keep seams off them but don't insist
    const pierR = sb.path.style === 'trestle' || sb.path.style === 'viaduct' ? 8 : 20;
    for (const d of sb.supports) avoid.push({ p: frameAt(sb.path, cum, d).p, r: pierR, w: sb.path.style === 'trestle' || sb.path.style === 'viaduct' ? 4 : 8, why: sb.road ? 'road bridge pier' : 'bridge pier' });
  }
  for (const mi of modelInfo) avoid.push({ p: [(mi.b.min[0] + mi.b.max[0]) / 2, (mi.b.min[1] + mi.b.max[1]) / 2], r: Math.max(mi.b.max[0] - mi.b.min[0], mi.b.max[1] - mi.b.min[1]) / 2 + 8, w: 6, why: 'model' });
  for (const p of railJoints(wps)) avoid.push({ p, r: 8, w: 2, why: 'rail joiner' });
  for (const w of wirePoints) avoid.push({ p: w.p, r: 15, w: 5, why: 'wire hole' });

  progress('Cutting into tiles', 0.06);
  const tiling = time('computeTiling', () => computeTiling(wasm, input.board, printer, jointExtra(J), avoid));
  warnings.push(...tiling.warnings);
  for (const mi of modelInfo) {
    const crosses = tiling.xs.slice(1, -1).some((x) => x > mi.b.min[0] && x < mi.b.max[0]) || tiling.ys.slice(1, -1).some((y) => y > mi.b.min[1] && y < mi.b.max[1]);
    if (crosses && !mi.m.separate) warnings.push(`Model "${mi.m.name}" crosses a tile seam (move it, or set it to print as a separate part)`);
  }
  const fitOut = { runs: fit.runs, levels: lv, samples: fit.samples, centrelines: fit.centrelines, tunnelLines: fit.tunnelLines, bridgeLines: fit.bridgeLines, bridges: fit.bridges, roadGrades: fit.roadGrades, riversHeld: fit.riversHeld, bridgeClashes: fit.bridgeClashes, roadBridges: fit.roadBridges, rise: fit.rise, riseGrid: fit.riseGrid };
  if (input.previewOnly) {
    return { parts: [], tiling, fit: fitOut, fittedGrid: grid, joints: [], fixings: [], hardware: [], lidTiles: [], separateModels: [], warnings, placedWarnings };
  }

  // feature context
  const pocketBoxes = modelInfo.filter((mi) => mi.m.mode === 'sub' || mi.m.separate).map((mi) => mi.b);
  const ctx: FeatureCtx = {
    heightAt: (x, y) => sample(grid, x, y),
    clearOf: (p, r) => {
      if (trackIndex.nearest(p, r + lv.boreHalfWidth + 5) < r + Math.max(lv.boreHalfWidth, roadHW + input.fit.shoulder)) return false;
      if (wirePoints.some((w) => Math.hypot(w.p[0] - p[0], w.p[1] - p[1]) < r + roadHW + print.wireHole)) return false;
      if (pocketBoxes.some((b) => p[0] > b.min[0] - r && p[0] < b.max[0] + r && p[1] > b.min[1] - r && p[1] < b.max[1] + r)) return false;
      return true;
    },
    print,
  };
  // test fit: the two tiles, a band either side of their shared seam(s), and that seam's joints only
  const TF = input.testFit;
  let band: CrossSection | null = null;
  let testInfo: BuildOutput['testFit'];
  if (TF) {
    const pair = (s: { a: string; b: string }) => (s.a === TF.a && s.b === TF.b) || (s.a === TF.b && s.b === TF.a);
    const seams = tiling.seams.filter(pair);
    if (!seams.length) throw new Error(`Tiles ${TF.a} and ${TF.b} don't share an edge. Pick two neighbouring tiles.`);
    const depth = Math.max(TF.depth, jointExtra(J) + 10);
    band = new wasm.CrossSection(seams.map((s) => {
      const r: Vec2[] = s.axis === 'x'
        ? [[s.at - depth, s.from], [s.at + depth, s.from], [s.at + depth, s.to], [s.at - depth, s.to]]
        : [[s.from, s.at - depth], [s.to, s.at - depth], [s.to, s.at + depth], [s.from, s.at + depth]];
      return r;
    }), 'Positive');
    testInfo = { a: TF.a, b: TF.b, depth, capZ: TF.capHeight, seamLength: seams.reduce((n, s) => n + s.to - s.from, 0) };
  }
  const jointFeatures = planJoints(TF ? tiling.seams.filter((s) => (s.a === TF.a && s.b === TF.b) || (s.a === TF.b && s.b === TF.a)) : tiling.seams, J, ctx, warnings);
  const fixings = planFixings(tiling.tiles, FX, input.boardHoles, ctx, warnings);

  // ----- world track solids -----
  progress('Building track seat and tunnels', 0.1);
  const seatCS0 = corridor(wasm, fit.centrelines, roadHW + input.fit.seatTolerance);
  const motorDiscs = wirePoints.filter((w) => w.kind === 'motor').map((w) => disc(w.p, 8, 16));
  const seatCS = motorDiscs.length ? seatCS0.add(new wasm.CrossSection(motorDiscs, 'Positive')) : seatCS0;
  // On a grade, flat solids along the track are lifted by the track's rise where they stand (refined
  // first so long faces bend with it); vertices on the board stay put.
  const RG = fit.riseGrid, graded = RG.max > 0;
  const lift = (m: Manifold): Manifold => (graded ? m.refineToLength(4).warp((v) => { if (v[2] > 0.25) v[2] += riseAt(RG, v[0], v[1]); }) : m);
  const seat = lift(extrudeBetween(seatCS, lv.roadbedBottom, lv.railTop + 0.5));
  const envelope = lift(extrudeBetween(corridor(wasm, fit.centrelines, C.clearance.width / 2), lv.railTop, lv.clearanceTop));
  // The bore is built per tile from short convex pieces: the hull of the bore profile (walls plus
  // a 45° roof) at both ends of each ~8 mm piece of tunnel centreline. Pieces are stretched 1 mm
  // past their ends so bends leave no gaps.
  const boreSegs: { a: Vec2; b: Vec2 }[] = [];
  for (const line of fit.tunnelLines) for (const seg of resample(line, 8)) boreSegs.push(seg);
  const boreFor = (b: { min: number[]; max: number[] }): Manifold | null => {
    const hw = lv.boreHalfWidth, pad = hw + 2;
    const pieces = boreSegs.filter(({ a, b: c }) => Math.max(a[0], c[0]) > b.min[0] - pad && Math.min(a[0], c[0]) < b.max[0] + pad && Math.max(a[1], c[1]) > b.min[1] - pad && Math.min(a[1], c[1]) < b.max[1] + pad);
    if (!pieces.length) return null;
    const prof: [number, number][] = [[-hw, lv.roadbedBottom - 0.01], [hw, lv.roadbedBottom - 0.01], [hw, lv.boreWallTop], [0, lv.boreTop], [-hw, lv.boreWallTop]];
    const hulls = pieces.map(({ a, b: c }) => {
      const L = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
      const ux = (c[0] - a[0]) / L, uy = (c[1] - a[1]) / L, nx = -uy, ny = ux;
      const pts: Vec3[] = [];
      for (const [px, py, ext] of [[a[0], a[1], -1], [c[0], c[1], 1]]) { const zr = riseAt(RG, px, py); for (const [u, z] of prof) pts.push([px + ux * ext + nx * u, py + uy * ext + ny * u, z + zr]); }
      return wasm.Manifold.hull(pts);
    });
    return wasm.Manifold.union(hulls);
  };
  let lidCSWorld: CrossSection | null = null;
  // (half a millimetre down the bore's walls: split exactly at their top, the lid's cut met the bore's
  // edge flush and left paper-thin slivers in the tile)
  const zSplit = lv.boreWallTop - 0.5;
  if (fit.tunnelLines.length) {
    if (LIDS.mode === 'removable') lidCSWorld = corridor(wasm, fit.tunnelLines, lv.boreHalfWidth + LIDS.margin);
    for (const run of fit.runs) {
      if (LIDS.mode === 'solid' && run.length > (cat.scale === 'HO' ? 500 : 300)) warnings.push(`A ${Math.round(run.length)} mm tunnel has no access for cleaning or re-railing (solid lids chosen)`);
    }
  }

  // ----- bridges -----
  // Each bridge (track or road) is a printed deck in its style resting in a pocket cut into the ground
  // at each end. Its supports (plain piers, trestle bents or a viaduct's arched wall) are printed with
  // the tiles, up to just under the deck; the deck splits over the supports so every piece fits the
  // printer. All of it is built from convex pieces that follow the deck's grade.
  const hullUnion = (hs: Hull[]): Manifold | null => (hs.length ? wasm.Manifold.union(hs.map((h) => wasm.Manifold.hull(h))) : null);
  const deckLines = fit.bridges.flatMap((b) => b.deck);
  const deckHW = lv.deckHalfWidth;
  const supports = hullUnion(styled.flatMap((sb) => supportHulls(sb.path, BS, sb.from, sb.to, sb.supports, print.tolerance)));
  const pockets = hullUnion(styled.flatMap((sb) => pocketHulls(sb, BS, print.tolerance, sb.road ? sb.path.parapetHeight + 2 : lv.railTop - lv.roadbedBottom + 0.5)));
  for (const b of fit.bridges) {
    if (b.deck.length > 1) warnings.push(`A bridge's track branches: its deck is printed as ${b.deck.length} pieces`);
  }
  const roadBridges = fit.roadBridges ?? [];
  // the hollowing leaves solid ground under the supports
  const supportKeep: Vec2[][] = supports ? polysOf(supports.project().offset(1, 'Miter', 2)) : [];

  // ----- cavity height grid (hollowing) -----
  let cavity: Float32Array | null = null;
  let cavityGrid: HeightGrid | null = null;
  const surfaceIDs = new Set<number>(modelInfo.filter((mi) => mi.m.mode === 'add').map((mi) => mi.id));
  if (print.hollow && !input.testFit) {
    progress('Planning hollow shells', 0.14);
    const er = erode(grid, print.wall);
    cavity = new Float32Array(er.h.length);
    for (let k = 0; k < cavity.length; k++) cavity[k] = er.h[k] - print.wall;
    const floorCap = lv.roadbedBottom - print.minFloor;
    const Rk = (k: number) => (graded ? RG.h[k] : 0); // the rise lattice is on the fitted grid
    const dTrack = distanceField(grid, fit.centrelines, [], roadHW + input.fit.shoulder + print.wall + 2);
    for (let k = 0; k < cavity.length; k++) if (dTrack[k] <= roadHW + input.fit.shoulder + print.wall) cavity[k] = Math.min(cavity[k], floorCap + Rk(k));
    for (const rb of roadBridges) {
      const hw = Math.max(rb.left, rb.right) + print.tolerance + print.wall;
      const dR = distanceField(grid, [rb.line], [], hw + 2);
      const cap = Math.min(...rb.top) - rb.deck - (rb.depth ?? 0) - print.tolerance - print.minFloor;
      for (let k = 0; k < cavity.length; k++) if (dR[k] <= hw) cavity[k] = Math.min(cavity[k], cap);
    }
    if (deckLines.length) {
      // keep a full floor under the deck pockets
      const dD = distanceField(grid, deckLines, [], deckHW + print.wall + 2);
      const pocketCap = lv.deckBottom - BS.girderDepth - print.tolerance - print.minFloor;
      for (let k = 0; k < cavity.length; k++) if (dD[k] <= deckHW + print.tolerance + print.wall) cavity[k] = Math.min(cavity[k], pocketCap + Rk(k));
    }
    if (tunnelPts.length) {
      const R = lv.boreHalfWidth + print.wall + (LIDS.mode === 'removable' ? LIDS.margin + print.wall : 0);
      const dT = distanceField(grid, fit.tunnelLines, [], R + 2);
      for (let k = 0; k < cavity.length; k++) {
        if (dT[k] <= lv.boreHalfWidth + print.wall) cavity[k] = Math.min(cavity[k], floorCap + Rk(k));
        else if (dT[k] <= R) cavity[k] = Math.min(cavity[k], zSplit - 4 - print.wall + Rk(k));
      }
    }
    for (const mi of modelInfo) {
      if (mi.m.mode !== 'sub' && !mi.m.separate) continue;
      const proj = mi.solid.project();
      const grown = proj.offset(print.wall + 1, 'Round', 2, 24);
      rasterCap(grid, cavity, polysOf(grown), mi.b.min[2] - print.minFloor);
      proj.delete(); grown.delete();
    }
    for (let k = 0; k < cavity.length; k++) if (cavity[k] < 1.5) cavity[k] = -0.5;
    // The cavity is hidden, so build it on a coarser grid (min-pooled, so the roof never gets thinner).
    const f = Math.max(1, Math.round(2.5 / grid.cell));
    if (f > 1) {
      const cg = makeGrid((grid.nx - 1) * grid.cell, (grid.ny - 1) * grid.cell, grid.cell * f, grid.x0, grid.y0);
      for (let j = 0; j < cg.ny; j++) for (let i = 0; i < cg.nx; i++) {
        let m = Infinity;
        for (let dj = -f; dj <= f; dj++) for (let di = -f; di <= f; di++) {
          const gi = i * f + di, gj = j * f + dj;
          if (gi < 0 || gj < 0 || gi >= grid.nx || gj >= grid.ny) continue;
          m = Math.min(m, cavity[gj * grid.nx + gi]);
        }
        cg.h[j * cg.nx + i] = m === Infinity ? -0.5 : m;
      }
      cavityGrid = cg;
    } else cavityGrid = { ...grid, h: cavity };
  }

  const gr = gridRange(grid);
  const topZ = Math.max(gr.max, ...modelInfo.map((mi) => mi.b.max[2])) + 5;
  const boardCS = new wasm.CrossSection(input.board, 'EvenOdd');

  const parts: Part[] = [];
  const lidTiles: string[] = [];
  const bedX = printer.bedX - 2 * printer.margin, bedY = printer.bedY - 2 * printer.margin;

  const pushPart = (m: Manifold, name: string, kind: PartKind, tile: string | undefined, notes: string[] = [], qty = 1) => {
    if (m.isEmpty()) return;
    m = dropCrumbs(wasm, m);
    const b = m.boundingBox();
    const offset: Vec3 = [-b.min[0], -b.min[1], -b.min[2]];
    const moved = m.translate(offset);
    const size: Vec3 = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    const fitsFlat = (size[0] <= bedX && size[1] <= bedY) || (size[1] <= bedX && size[0] <= bedY);
    const fits = fitsFlat && size[2] <= printer.maxZ;
    if (!fits) notes.push(`Does not fit the printer (${size.map((v) => v.toFixed(0)).join(' × ')} mm)`);
    parts.push({
      name, kind, tile, mesh: toTriMesh(moved), world: { min: [...b.min] as Vec3, max: [...b.max] as Vec3 }, offset, size, fits, qty,
      overhangArea: overhangArea(m, surfaceIDs), volume: Math.abs(m.volume()), sparse: time('sparseVolumes', () => sparseVolumes(moved)), notes,
    });
    moved.delete();
  };

  /** Split a part into stacked layers when it is taller than the printer allows. */
  const splitTall = (m: Manifold, name: string, kind: PartKind, tile: string, notes: string[], regPts: Vec2[], zBase: number) => {
    const b = m.boundingBox();
    const h = b.max[2] - zBase;
    if (b.max[2] - b.min[2] <= printer.maxZ) { pushPart(m, name, kind, tile, notes); return; }
    const n = Math.ceil(h / (printer.maxZ - 1));
    let rest = m;
    for (let k = 1; k < n; k++) {
      const z = zBase + (h * k) / n;
      // registration holes across the split
      const holes = regPts.filter((p) => sample(grid, p[0], p[1]) > z + 10).slice(0, 3)
        .map((p) => wasm.Manifold.cylinder(10, (LIDS.pinDiameter + LIDS.pinClearance) / 2, (LIDS.pinDiameter + LIDS.pinClearance) / 2, 20).translate([p[0], p[1], z - 5]));
      if (holes.length) rest = rest.subtract(wasm.Manifold.union(holes));
      const [above, below] = rest.splitByPlane([0, 0, 1], z);
      pushPart(below, `${name}-L${k}`, 'layer', tile, [...notes, `Layer ${k} of ${n}`]);
      rest = above;
      if (!holes.length) warnings.push(`${name}: no room for registration pins between layers ${k} and ${k + 1}`);
    }
    pushPart(rest, `${name}-L${n}`, 'layer', tile, [...notes, `Layer ${n} of ${n}`]);
  };

  const ribsFor = (b: Tile['bounds']): CrossSection | null => {
    if (print.ribSpacing <= 0) return null;
    const polys: Vec2[][] = [];
    const t = print.ribThickness / 2;
    for (let x = Math.ceil(b.minX / print.ribSpacing) * print.ribSpacing; x < b.maxX; x += print.ribSpacing) polys.push([[x - t, b.minY - 5], [x + t, b.minY - 5], [x + t, b.maxY + 5], [x - t, b.maxY + 5]]);
    for (let y = Math.ceil(b.minY / print.ribSpacing) * print.ribSpacing; y < b.maxY; y += print.ribSpacing) polys.push([[b.minX - 5, y - t], [b.maxX + 5, y - t], [b.maxX + 5, y + t], [b.minX - 5, y + t]]);
    return polys.length ? new wasm.CrossSection(polys, 'Positive') : null;
  };

  let tiles = TF ? tiling.tiles.filter((t) => t.id === TF.a || t.id === TF.b) : input.onlyTiles ? tiling.tiles.filter((t) => input.onlyTiles!.includes(t.id)) : tiling.tiles;
  if (input.tileShard) { const { k, n } = input.tileShard; tiles = tiles.filter((_, i) => i % n === k); }
  for (let ti = 0; ti < tiles.length; ti++) {
    const tile = tiles[ti];
    progress(`Building tile ${tile.id}`, 0.18 + (0.72 * ti) / tiles.length);
    const cut: Cutters = emptyCutters();
    for (const f of jointFeatures) jointCutters(wasm, f, tile, J, cut);
    for (const f of fixings) if (f.tile === tile.id) fixingCutters(wasm, f, FX, print, cut);
    // footprint (with puzzle tabs)
    let fp = new wasm.CrossSection(tile.rings, 'EvenOdd');
    if (cut.footprintAdd.length) fp = fp.add(new wasm.CrossSection(cut.footprintAdd, 'Positive')).intersect(boardCS);
    if (cut.footprintSub.length) fp = fp.subtract(new wasm.CrossSection(cut.footprintSub, 'Positive'));
    if (band) fp = fp.intersect(band);
    const fb = fp.bounds();
    const i0 = Math.floor((fb.min[0] - grid.x0) / grid.cell) - 2, i1 = Math.ceil((fb.max[0] - grid.x0) / grid.cell) + 2;
    const j0 = Math.floor((fb.min[1] - grid.y0) / grid.cell) - 2, j1 = Math.ceil((fb.max[1] - grid.y0) / grid.cell) + 2;
    const prism = fp.extrude(topZ + 2);
    const tol = print.meshTolerance ?? 0.1;
    let solid = stage(`${tile.id} terrain solid`, () => (tol > 0 ? heightfieldSolidAdaptive(wasm, grid, i0, i1, j0, j1, 0, grid.h, tol) : heightfieldSolid(wasm, grid, i0, i1, j0, j1, 0)).asOriginal());
    // additive models (protected first)
    const inTile = (mi: { b: { min: Vec3; max: Vec3 } }) => mi.b.max[0] > fb.min[0] && mi.b.min[0] < fb.max[0] && mi.b.max[1] > fb.min[1] && mi.b.min[1] < fb.max[1];
    const addModel = (mi: typeof modelInfo[number]) => {
      let s = mi.solid;
      if (mi.m.extendBase) {
        const proj = s.project();
        s = s.add(extrudeBetween(proj, 0, mi.b.min[2] + 0.5));
      }
      solid = solid.add(s);
    };
    for (const mi of modelInfo) if (mi.m.mode === 'add' && !mi.m.separate && mi.m.protectTrack && inTile(mi)) addModel(mi);
    for (const mi of modelInfo) {
      if (!inTile(mi)) continue;
      if (mi.m.mode === 'sub' || mi.m.separate) {
        let s = grow(mi.solid, mi.m.clearance ?? print.tolerance);
        if (mi.m.mode === 'sub') s = s.trimByPlane([0, 0, 1], mi.m.depthLimit);
        solid = solid.subtract(s);
      }
    }
    solid = stage(`${tile.id} models + seat`, () => solid.subtract(seat).subtract(envelope));
    if (supports) solid = stage(`${tile.id} bridge supports`, () => solid.add(supports));
    if (pockets) solid = stage(`${tile.id} bridge pockets`, () => solid.subtract(pockets));
    const bore = boreFor(fb);
    if (bore) solid = stage(`${tile.id} bore`, () => solid.subtract(bore));
    for (const mi of modelInfo) if (mi.m.mode === 'add' && !mi.m.separate && !mi.m.protectTrack && inTile(mi)) addModel(mi);
    solid = stage(`${tile.id} clip`, () => solid.intersect(prism));

    // label pad position
    let labelAt: Vec2 | null = null;
    const labelPx = cat.scale === 'HO' ? 1.6 : 1.2;
    const labelW = textWidth(tile.id, labelPx) + 12, labelH = 7 * labelPx + 4;
    if (print.labels && !TF) {
      const inset = fp.offset(-(Math.max(print.wall, 3) + Math.max(labelW, labelH) / 2 + 2), 'Miter', 2);
      const pts = polysOf(inset);
      inset.delete();
      if (pts.length) {
        const ib = bbox(pts.flat());
        const cands: Vec2[] = [];
        for (let fx = 0.5; fx >= 0; fx -= 0.1) for (const sx of [1, -1]) for (const sy of [1, -1]) cands.push([(ib.minX + ib.maxX) / 2 + sx * fx * (ib.maxX - ib.minX), (ib.minY + ib.maxY) / 2 + sy * fx * (ib.maxY - ib.minY)]);
        cands.reverse();
        labelAt = cands.find((p) => pointInRings(p, pts) && ctx.clearOf(p, Math.max(labelW, labelH) / 2)) ?? cands.find((p) => pointInRings(p, pts)) ?? null;
      }
      if (!labelAt) warnings.push(`Tile ${tile.id}: no room for the underside label`);
    }

    // registration points for tall tiles / lids
    const regPts: Vec2[] = [];
    {
      const b = tile.bounds;
      for (let fx = 0.25; fx < 1; fx += 0.25) for (let fy = 0.25; fy < 1; fy += 0.25) {
        const p: Vec2 = [b.minX + fx * (b.maxX - b.minX), b.minY + fy * (b.maxY - b.minY)];
        if (pointInRings(p, tile.rings) && ctx.clearOf(p, 6)) regPts.push(p);
      }
      regPts.sort((p, q) => sample(grid, q[0], q[1]) - sample(grid, p[0], p[1]));
    }

    // hollow
    if (cavityGrid && !TF) {
      const cgd = cavityGrid;
      const rim = FX.style === 'glue' ? Math.max(print.wall, FX.glue.rimWidth) : Math.max(print.wall, 3);
      // flat ceilings, one per rib cell, so the hollow prints without supports (lowered by the
      // tolerance so the simplified terrain surface never thins the roof)
      const flat = flatCeilingCavity(wasm, cgd, [fb.min[0], fb.min[1]], [fb.max[0], fb.max[1]], print.ribSpacing > 0 ? print.ribSpacing : DEFAULT_CAVITY_CELL, tol);
      const inner = fp.offset(-rim, 'Miter', 2);
      let cav = flat ? flat.intersect(extrudeBetween(inner, -1, topZ)) : wasm.Manifold.union([]);
      const keep: Vec2[][] = [...cut.keep];
      for (const w of wirePoints) keep.push(disc(w.p, print.wireHole / 2 + roadHW + print.wall, 20));
      for (const p of regPts.slice(0, 3)) keep.push(disc(p, LIDS.pinDiameter / 2 + print.wall + 2, 16));
      keep.push(...supportKeep);
      if (labelAt) keep.push([[labelAt[0] - labelW / 2, labelAt[1] - labelH / 2], [labelAt[0] + labelW / 2, labelAt[1] - labelH / 2], [labelAt[0] + labelW / 2, labelAt[1] + labelH / 2], [labelAt[0] - labelW / 2, labelAt[1] + labelH / 2]]);
      const ribs = ribsFor(tile.bounds);
      let keepCS = new wasm.CrossSection(keep, 'Positive');
      if (ribs) keepCS = keepCS.add(ribs);
      cav = cav.subtract(extrudeBetween(keepCS, -2, topZ + 1));
      solid = stage(`${tile.id} hollow`, () => solid.subtract(cav));
      cav.delete(); inner.delete(); keepCS.delete();
    }

    // wire holes: slots across the roadbed so the wire can drop on either side
    for (const w of wps) for (const wp of w.wirePoints) {
      if (!pointInRings(wp.p, tile.rings)) continue;
      const hdg = w.ends[1] ? Math.atan2(w.ends[1].y - w.ends[0].y, w.ends[1].x - w.ends[0].x) : 0;
      const nx = -Math.sin(hdg), ny = Math.cos(hdg);
      const half = wp.kind === 'motor' ? 2 : roadHW + 3;
      const a: Vec2 = [wp.p[0] - nx * half, wp.p[1] - ny * half], b: Vec2 = [wp.p[0] + nx * half, wp.p[1] + ny * half];
      const slot = corridor(wasm, [[a, b]], print.wireHole / 2).add(new wasm.CrossSection([disc(a, print.wireHole / 2), disc(b, print.wireHole / 2)], 'Positive'));
      cut.sub.push(extrudeBetween(slot, -1, topZ + 1));
    }
    // label (debossed into the underside, mirrored so it reads with the tile upside down)
    if (labelAt) {
      const txt = textPolys(tile.id, labelPx, true).map((poly) => poly.map(([x, y]) => [x + labelAt![0] - labelW / 2 + 2 + 0, y + labelAt![1] - (7 * labelPx) / 2] as Vec2));
      const arrow = northArrow(7 * labelPx).map((poly) => poly.map(([x, y]) => [x + labelAt![0] + labelW / 2 - 5, y + labelAt![1]] as Vec2));
      cut.sub.push(extrudeBetween(new wasm.CrossSection([...txt, ...arrow], 'Positive'), -1, 0.6));
    }
    if (cut.sub.length) solid = stage(`${tile.id} hardware`, () => solid.subtract(wasm.Manifold.union(cut.sub)));
    if (cut.add.length) solid = solid.add(wasm.Manifold.union(cut.add));

    const notes: string[] = [];
    // tunnel lids
    if (lidCSWorld && !TF) {
      // (the lid's cut reaches past the tile's edges: flush with them, it left paper-thin slivers on the
      // seam faces)
      const fpOut = fp.offset(1, 'Miter', 2);
      const lidCS = lidCSWorld.intersect(fpOut);
      fpOut.delete();
      if (!lidCS.isEmpty()) {
        const lidCut = lift(extrudeBetween(lidCS, zSplit, topZ + 3));
        let lid = solid.intersect(lidCut);
        let base = solid.subtract(lidCut);
        if (!lid.isEmpty() && lid.volume() > 1) {
          // register pins and finger notches
          const reg: Manifold[] = [];
          const notchCut: Manifold[] = [];
          const pinR = (LIDS.pinDiameter + LIDS.pinClearance) / 2, depth = 4;
          const off = lv.boreHalfWidth + LIDS.margin / 2;
          let notchDone = false;
          // spread pins along the part of each tunnel inside this tile: at least two, then every ~70 mm
          for (const line of fit.tunnelLines) {
            const inside = line.filter((q) => pointInRings(q, tile.rings));
            if (inside.length < 2) continue;
            const cum = [0];
            for (let k = 1; k < inside.length; k++) cum.push(cum[k - 1] + Math.hypot(inside[k][0] - inside[k - 1][0], inside[k][1] - inside[k - 1][1]));
            const L = cum[cum.length - 1];
            if (L < 10) continue;
            const n = Math.max(2, Math.round(L / 70));
            const targets = Array.from({ length: n }, (_, k) => (L * (k + 0.5)) / n);
            for (const tgt of targets) {
              const k = Math.max(1, cum.findIndex((c) => c >= tgt));
              const [a, b] = [inside[k - 1], inside[k]];
              const h = Math.atan2(b[1] - a[1], b[0] - a[0]);
              for (const sgn of [1, -1]) {
                const p: Vec2 = [b[0] - Math.sin(h) * off * sgn, b[1] + Math.cos(h) * off * sgn];
                // (the split rises with the track on a grade: at the plain split height the holes were
                // buried in the base, under the lid)
                const zs = zSplit + riseAt(RG, p[0], p[1]);
                if (!pointInRings(p, tile.rings) || sample(grid, p[0], p[1]) < zs + depth + print.wall) continue;
                reg.push(wasm.Manifold.cylinder(2 * depth, pinR, pinR, 20).translate([p[0], p[1], zs - depth]));
                if (LIDS.notch && !notchDone) {
                  const q: Vec2 = [b[0] - Math.sin(h) * (lv.boreHalfWidth + LIDS.margin) * sgn, b[1] + Math.cos(h) * (lv.boreHalfWidth + LIDS.margin) * sgn];
                  notchCut.push(wasm.Manifold.cube([14, 8, 5], true).rotate([0, 0, (h * 180) / Math.PI]).translate([q[0], q[1], zSplit + riseAt(RG, q[0], q[1])]));
                  notchDone = true;
                }
              }
            }
          }
          if (reg.length) { const u = wasm.Manifold.union(reg); lid = lid.subtract(u); base = base.subtract(u); }
          else warnings.push(`Tile ${tile.id}: tunnel lid has no room for register pins`);
          if (notchCut.length) { const u = wasm.Manifold.union(notchCut); lid = lid.subtract(u); base = base.subtract(u); }
          lidTiles.push(tile.id);
          splitTall(lid, `${tile.id}-lid`, 'lid', tile.id, [`Register pins: ${reg.length}`], regPts, lid.boundingBox().min[2]);
          solid = base;
          notes.push('Has a removable tunnel lid');
        }
      }
    }
    if (TF) {
      // optional height cap: keeps the track seat, seam and joints, skips the mountains
      if (TF.capHeight !== null) solid = solid.trimByPlane([0, 0, -1], -TF.capHeight);
      const other = tile.id === TF.a ? TF.b : TF.a;
      pushPart(solid, `test-${tile.id}`, 'test', tile.id, [`Strip of ${tile.id} along its edge with ${other}`]);
    } else stage(`${tile.id} lids + export`, () => { splitTall(solid, tile.id, 'tile', tile.id, notes, regPts, 0); return null; });
    fp.delete(); prism.delete();
  }

  // separate parts
  const separateModels: BuildOutput['separateModels'] = [];
  const globalParts = !input.skipGlobalParts && !TF;
  const boardPrism = boardCS.extrude(topZ + 10).translate([0, 0, -topZ]);
  for (const mi of modelInfo) {
    if (!mi.m.separate || mi.m.mode !== 'add') continue;
    separateModels.push({ name: mi.m.name, at: [(mi.b.min[0] + mi.b.max[0]) / 2, (mi.b.min[1] + mi.b.max[1]) / 2] });
    if (!globalParts) continue;
    let s = mi.solid;
    if (mi.m.extendBase) {
      const proj = s.project();
      const pb = proj.bounds();
      const ground = Math.min(sample(grid, pb.min[0], pb.min[1]), sample(grid, pb.max[0], pb.max[1]), sample(grid, (pb.min[0] + pb.max[0]) / 2, (pb.min[1] + pb.max[1]) / 2));
      s = s.add(extrudeBetween(proj, Math.max(0, ground - 2), mi.b.min[2] + 0.5));
    }
    s = s.intersect(boardCS.extrude(topZ + 20).translate([0, 0, -10]));
    pushPart(s, `model-${mi.m.name}`, 'model', undefined, ['Print separately; drops into its pocket']);
  }
  boardPrism.delete();

  // pins and portals
  if ((globalParts || TF) && J.style === 'pins' && J.pins.printed && jointFeatures.length) {
    const r = J.pins.diameter / 2;
    const pin = wasm.Manifold.cylinder(J.pins.length, r, r, 24);
    pushPart(pin, 'joint-pin', 'pin', undefined, [`Print ${jointFeatures.length}`], jointFeatures.length);
  }
  if (globalParts && fit.runs.length && LIDS.mode === 'removable') {
    const r = LIDS.pinDiameter / 2;
    pushPart(wasm.Manifold.cylinder(7.4, r, r, 20), 'lid-pin', 'pin', undefined, ['Or use filament offcuts'], 0);
  }
  const portalCount = fit.runs.reduce((s, r) => s + r.portals.length, 0);
  if (globalParts && print.portals && portalCount) {
    const hw = lv.boreHalfWidth + 0.3, wallH = lv.boreWallTop - lv.roadbedBottom;
    const outer = wasm.CrossSection.square([2 * hw + 30, lv.boreTop - lv.roadbedBottom + 12]).translate([-(hw + 15), 0]);
    const hole = new wasm.CrossSection([[[-hw, -1], [hw, -1], [hw, wallH], [0, wallH + hw], [-hw, wallH]]]);
    const face = outer.subtract(hole).extrude(3);
    pushPart(face, 'tunnel-portal', 'portal', undefined, [`Print ${portalCount}; glue at each portal`], portalCount);
  }

  // bridge decks (track and road), one part per piece between supports
  if (globalParts) {
    let n = 0;
    const roadIdx = new Map<string, number>();
    for (const sb of styled) {
      const pieces = deckPieces(sb, print.tolerance);
      const style = STYLE_NAMES[sb.path.style];
      let i = 0;
      if (sb.road && !roadIdx.has(sb.road + sb.from)) roadIdx.set(sb.road + sb.from, roadIdx.size + 1);
      for (const pc of pieces) {
        const deck = hullUnion(deckHulls(pc.path, BS));
        if (!deck) continue;
        const rest = pc.ends === 'both' ? 'Rests in the pockets at both ends' : pc.ends === 'one' ? 'Rests on a pocket and a support; glue or pin over the support' : 'Rests on a support at each end; glue or pin over them';
        if (sb.road) {
          const ri = roadIdx.get(sb.road + sb.from)!;
          const name = pieces.length > 1 ? `road-bridge-${ri}-${String.fromCharCode(97 + i)}` : `road-bridge-${ri}`;
          pushPart(deck, name, 'bridge', undefined, [`${sb.name}: ${style.toLowerCase()} deck ${pc.length.toFixed(0)} mm long, ${(sb.path.left + sb.path.right).toFixed(0)} mm wide`, rest]);
        } else {
          n++;
          pushPart(deck, `bridge-${n}`, 'bridge', undefined, [`${style} deck ${pc.length.toFixed(0)} mm long${sb.water ? ' over water' : ''}`, rest]);
        }
        i++;
      }
    }
  }

  // thin printed drilling-template pieces, one per tile
  if (globalParts && FX.style !== 'glue' && FX.templatePieces) {
    for (const tile of tiling.tiles) {
      const fs = fixings.filter((f) => f.tile === tile.id);
      if (!fs.length) continue;
      let plate = new wasm.CrossSection(tile.rings, 'EvenOdd');
      const holes = fs.map((f) => disc(f.p, 1.2, 16));
      const b = tile.bounds;
      const label = textPolys(`${tile.id}`, 2, false).map((poly) => poly.map(([x, y]) => [x + (b.minX + b.maxX) / 2 - textWidth(tile.id, 2) / 2, y + (b.minY + b.maxY) / 2] as Vec2));
      plate = plate.subtract(new wasm.CrossSection([...holes, ...label], 'Positive'));
      pushPart(plate.extrude(1.2), `${tile.id}-drill-template`, 'template', tile.id, ['Lay on the board, mark through the holes']);
      plate.delete();
    }
  }

  // hardware list
  const hardware: HardwareItem[] = [...jointHardware(jointFeatures, J), ...fixingHardware(fixings, FX)];
  finaliseLidPins(parts, hardware, LIDS.pinDiameter);

  // thin ground warning
  let thin = 0;
  for (let k = 0; k < grid.h.length; k++) if (grid.h[k] < print.minFloor) thin++;
  if (thin) warnings.push(`${Math.round(thin * grid.cell * grid.cell)} mm² of ground is thinner than the minimum floor (${print.minFloor} mm); raise the base height`);

  progress('Done', 1);
  boardCS.delete();
  return { parts, tiling, fit: fitOut, fittedGrid: grid, joints: jointFeatures, fixings: TF ? [] : fixings, hardware: TF ? jointHardware(jointFeatures, J) : hardware, lidTiles, separateModels, warnings, placedWarnings, testFit: testInfo };
}

/**
 * A part without the loose crumbs (under 1 mm³) that cuts meeting almost flush can leave: paper-thin
 * sheets and splinters that print as nothing and show as specks floating beside the part.
 */
export function dropCrumbs(wasm: ManifoldToplevel, m: Manifold): Manifold {
  const pieces = m.decompose();
  if (pieces.length < 2) { for (const q of pieces) q.delete(); return m; }
  const keep = pieces.filter((q) => Math.abs(q.volume()) >= 1);
  const out = keep.length === pieces.length ? m : keep.length ? wasm.Manifold.compose(keep) : m;
  for (const q of pieces) q.delete();
  return out;
}

/** How much room a bridge leaves above the board for the ground and water under it, in words. */
function roomText(low: number): string {
  return low < 0 ? `The clearance asked for would put the ground ${(-low).toFixed(1)} mm below the board` : `There is only ${low.toFixed(1)} mm above the board`;
}

/** Count lid register pins across all lid parts and update the hardware list and the pin part's quantity. */
export function finaliseLidPins(parts: Part[], hardware: HardwareItem[], pinDiameter: number): void {
  const n = parts.filter((p) => p.kind === 'lid' || (p.kind === 'layer' && p.name.includes('-lid'))).reduce((s, p) => s + Number((p.notes.find((x) => x.startsWith('Register pins:')) ?? ':0').split(':')[1]), 0);
  const i = hardware.findIndex((h) => h.item.startsWith('Lid register pin'));
  if (i >= 0) hardware.splice(i, 1);
  if (n) hardware.push({ item: `Lid register pin ${pinDiameter}×7.4 mm (printed, or filament offcuts)`, qty: n });
  const pin = parts.find((p) => p.name === 'lid-pin');
  if (pin) pin.qty = n;
}


