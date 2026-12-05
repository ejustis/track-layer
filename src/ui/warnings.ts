import type { App, Selection } from './state';
import type { Editor2D } from './editor2d';
import type { TrainSim } from '../sim/sim';
import type { TabId } from './panels';
import { worldPieces } from '../track/layout';
import { roadEarthworks, RoadGrade, RiverHeld, BridgeClash } from '../scenery/flatten';
import { MAX_JOINT_BREAK } from '../terrain/grade';
import type { Vec2 } from '../core';
import type { Where } from '../pipeline/build';
import { sampleSeg } from '../track/geometry';
import { roadLine, areaOutline } from '../scenery/areas';
import type { WorldPiece } from '../track/layout';

export interface Warning {
  level: 'bad' | 'warn';
  /** Heading it's listed under. */
  group: 'Track' | 'Scenery' | 'Tunnels' | 'Terrain fit' | 'Tiles';
  text: string;
  /** Where to go to fix it. */
  tab: TabId;
  select?: Selection;
  /** Where on the board it is, highlighted in the 2D plan and 3D view. */
  where?: Where;
  /**
   * A change that clears it, offered as "Fix" (undoable). Warnings without one need a decision only
   * you can make (where to move something), and are offered as "Show" instead: the view goes to it.
   */
  fix?: { label: string; run: () => void };
}

/** A track piece's centre lines. */
const pieceLines = (wp: WorldPiece | undefined): Vec2[][] => (wp ? wp.paths.map((sg) => sampleSeg(sg, 4).map((q) => [q.x, q.y] as Vec2)) : []);

/** An area's centre line (roads, rivers, paths) or outline (plots). */
function areaLines(app: App, id: string): Vec2[][] {
  const a = app.project.areas.find((x) => x.id === id);
  if (!a || a.pts.length < (a.shape === 'path' ? 2 : 3)) return [];
  if (a.shape === 'path') return [roadLine(a, app.cat.ratio)];
  const o = areaOutline(a, app.cat.ratio);
  return [[...o, o[0]]];
}

/** Points in order split where they jump (a tunnel's samples run in graph order only where they can). */
function chain(pts: Vec2[], gap = 12): Vec2[][] {
  const out: Vec2[][] = [];
  for (const p of pts) {
    const cur = out[out.length - 1], last = cur?.[cur.length - 1];
    if (cur && Math.hypot(p[0] - last[0], p[1] - last[1]) <= gap) cur.push(p); else out.push([p]);
  }
  return out;
}

/** Roads that had to be steeper than their grade, from the latest fit preview or build. */
export function gradeProblems(app: App): RoadGrade[] {
  const ids = new Set(app.project.areas.map((a) => a.id));
  return ((app.build ?? app.preview)?.fit.roadGrades ?? []).filter((r) => ids.has(r.id));
}

export const gradeText = (r: RoadGrade) =>
  `${r.name} has to climb ${(r.steepest * 100).toFixed(0)}% in places to meet the roads or track it joins (its grade is ${(r.limit * 100).toFixed(0)}%)`;

/** Rivers held down by a road crossing below their water, from the latest fit preview or build. */
export function heldRivers(app: App): RiverHeld[] {
  const ids = new Set(app.project.areas.map((a) => a.id));
  return ((app.build ?? app.preview)?.fit.riversHeld ?? []).filter((r) => ids.has(r.river) && ids.has(r.road));
}

export const heldText = (r: RiverHeld) =>
  `${r.roadName} crosses ${r.riverName} ${r.drop.toFixed(0)} mm below its water, so ${r.riverName} is cut down to pass under the bridge${r.fallsLost ? ` and loses ${r.fallsLost === 1 ? 'its waterfall' : `${r.fallsLost} waterfalls`}` : ''}. Raise ${r.roadName} there, or cross further downstream.`;

/** Road bridges that run into the track, from the latest fit preview or build. */
export function bridgeClashes(app: App): BridgeClash[] {
  const ids = new Set(app.project.areas.map((a) => a.id));
  return ((app.build ?? app.preview)?.fit.bridgeClashes ?? []).filter((c) => ids.has(c.road));
}

export const clashText = (c: BridgeClash) => c.placed
  ? `The bridge placed on ${c.roadName} runs into the track: its deck would sit on the track bed. Shorten it or move it clear of the track.`
  : `${c.roadName}'s bridge runs into the track: the water it crosses is too close to the track for the deck to rest on the ground before it. Move ${c.roadName} further from the track there.`;

let earthCache: { key: string; list: Warning[] } | null = null;

/** Roads that need deep cuts or fills (cached until the areas or terrain change). */
function earthworkWarnings(app: App): Warning[] {
  const key = `${app.areasVersion}:${app.terrainVersion}:${app.cat.ratio}`;
  if (earthCache?.key === key) return earthCache.list;
  const limit = 15 * (160 / app.cat.ratio), list: Warning[] = [];
  for (const a of app.project.areas) {
    if (a.shape !== 'path' || a.kind === 'river') continue;
    const ew = roadEarthworks(app.terrain, a);
    if (Math.max(ew.cut, ew.fill) > limit) {
      const wind = (a.kind === 'road' || a.kind === 'trail') && !a.switchbacks
        ? { label: `Wind ${a.name} up the slope in switchbacks`, run: () => app.edit(['areas'], (q) => { const x = q.areas.find((y) => y.id === a.id); if (x) x.switchbacks = true; }) }
        : undefined;
      list.push({ level: 'warn', group: 'Scenery', tab: 'scenery', select: { kind: 'area', id: a.id }, where: { lines: areaLines(app, a.id) }, fix: wind,
        text: `${a.name} ${ew.cut >= ew.fill ? `cuts ${ew.cut.toFixed(0)} mm into the ground` : `is built up ${ew.fill.toFixed(0)} mm`} at its deepest` });
    }
  }
  earthCache = { key, list };
  return list;
}

/** Everything the app currently flags, most serious first within each group. */
export function collectWarnings(app: App, ed: Editor2D, sim: TrainSim): Warning[] {
  const out: Warning[] = [];
  const p = app.project, cat = app.cat;
  // track
  if (p.layout.pieces.length) {
    const chk = ed.checks();
    const wps = worldPieces(cat, p.layout);
    const pieceSel = (i: number): Selection => (wps[i] ? { kind: 'piece', id: wps[i].placed.id } : null);
    for (const o of chk.overlaps) out.push({ level: 'bad', group: 'Track', tab: 'track', select: pieceSel(o.a), where: { lines: [...pieceLines(wps[o.a]), ...pieceLines(wps[o.b])] }, text: `${wps[o.a]?.placed.piece} and ${wps[o.b]?.placed.piece} overlap` });
    for (const o of chk.outside) out.push({ level: 'bad', group: 'Track', tab: 'track', select: pieceSel(o.piece), where: { lines: pieceLines(wps[o.piece]) }, text: `${wps[o.piece]?.placed.piece} is off the board or within ${p.board.trackMargin} mm of its edge` });
    if (chk.openEnds.length) out.push({ level: 'warn', group: 'Track', tab: 'track', where: { points: chk.openEnds.map((o) => [o.pose.x, o.pose.y] as Vec2) }, text: `${chk.openEnds.length} open end${chk.openEnds.length === 1 ? '' : 's'}: the track doesn't close` });
    const short = chk.inventory.rows.filter((r) => r.short > 0);
    if (short.length) out.push({ level: 'warn', group: 'Track', tab: 'track', text: `More pieces than you own: ${short.map((r) => `${r.short} × ${r.piece}`).join(', ')}` });
    // the grade: a joint where the change of grade is more than the joiners take
    const rise = (app.build ?? app.preview)?.fit.rise;
    if (rise && rise.worstBreak > MAX_JOINT_BREAK + 1e-4) out.push({ level: 'warn', group: 'Track', tab: 'fit', where: rise.worstAt ? { points: [rise.worstAt] } : undefined, text: `The grade changes by ${(rise.worstBreak * 100).toFixed(1)}% at a rail joint (more than ${(MAX_JOINT_BREAK * 100).toFixed(0)}%): the piece either side may not sit flat in its seat. Lower the steepest grade, or smooth the ground there.` });
  }
  // scenery
  const fit = (app.build ?? app.preview)?.fit;
  const rbLines = (road: string) => (fit?.roadBridges ?? []).filter((r) => r.road === road).map((r) => r.line);
  for (const x of ed.areaIssues()) {
    if (x.level === 'info') continue;
    const unfinished = x.text.includes(': needs at least');
    out.push({ level: x.level, group: 'Scenery', tab: 'scenery', select: unfinished ? undefined : { kind: 'area', id: x.area }, where: { lines: areaLines(app, x.area) }, text: x.text,
      fix: unfinished ? { label: 'Remove it', run: () => { app.edit(['areas', 'settings'], (q) => { q.areas = q.areas.filter((y) => y.id !== x.area); q.bridges = (q.bridges ?? []).filter((b) => b.road !== x.area); }); app.select(null); } } : undefined });
  }
  out.push(...earthworkWarnings(app));
  for (const r of gradeProblems(app)) {
    const g = Math.min(60, Math.ceil(r.steepest * 100));
    out.push({ level: 'warn', group: 'Scenery', tab: 'scenery', select: { kind: 'area', id: r.id }, where: { lines: areaLines(app, r.id) }, text: gradeText(r),
      fix: g > r.limit * 100 ? { label: `Let ${r.name} climb ${g}%`, run: () => app.edit(['areas'], (q) => { const x = q.areas.find((y) => y.id === r.id); if (x) x.grade = g; }) } : undefined });
  }
  for (const c of bridgeClashes(app)) {
    out.push({ level: 'bad', group: 'Scenery', tab: 'scenery', select: { kind: 'area', id: c.road }, where: { points: [c.at], lines: rbLines(c.road) }, text: clashText(c) });
  }
  for (const r of heldRivers(app)) {
    out.push({ level: 'warn', group: 'Scenery', tab: 'scenery', select: { kind: 'area', id: r.road }, where: { lines: [...areaLines(app, r.river), ...rbLines(r.road)] }, text: heldText(r) });
  }
  // fit preview
  if (app.previewState.error) out.push({ level: 'bad', group: 'Terrain fit', tab: 'fit', text: `The fit preview failed: ${app.previewState.error}`, fix: { label: 'Run the preview again', run: () => app.runPreview() } });
  // tunnels (needs the fit preview)
  const rep = app.preview ? sim.clearance() : null;
  const widen = rep?.fixMargin != null ? { label: `Widen the bores (clearance margin ${p.fit.clearanceMargin} → ${rep.fixMargin} mm)`, run: () => app.edit(['settings'], (q) => { q.fit.clearanceMargin = rep.fixMargin!; }) } : undefined;
  // (the thin-roof points that lie along a tunnel)
  const thinIn = (lines: Vec2[][]) => (rep?.thin ?? []).filter((p) => lines.some((l) => l.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1)));
  for (const t of rep?.tunnels ?? []) {
    const name = `Tunnel ${t.index + 1}`;
    const pf = app.preview?.fit, run = pf?.runs[t.index], along = run ? chain(run.samples.map((i) => [pf!.samples[i].x, pf!.samples[i].y] as Vec2)) : [];
    const tunnelAt: Where = { lines: along };
    if (!t.fits) out.push({ level: 'bad', group: 'Tunnels', tab: 'preview', where: tunnelAt, fix: widen, text: `${name} is too tight for the ${t.needBy} (needs ${t.need.toFixed(1)} mm each side, bore gives ${t.bore.toFixed(1)} mm)` });
    if (t.tooTall) out.push({ level: 'bad', group: 'Tunnels', tab: 'preview', where: tunnelAt, text: `${name} is too low for the train` });
    if (t.thinRoof) out.push({ level: 'warn', group: 'Tunnels', tab: 'fit', where: { lines: along, points: thinIn(along) }, text: `${name}'s roof is only ${Math.max(0, t.roof).toFixed(1)} mm thick (minimum ${p.fit.roofMin} mm)` });
  }
  // built tiles
  const b = app.build;
  if (b && !b.testFit) {
    for (const part of b.parts.filter((x) => !x.fits)) out.push({ level: 'bad', group: 'Tiles', tab: 'print', select: { kind: 'part', name: part.name }, text: `${part.name} doesn't fit the printer (${part.size.map((v) => v.toFixed(0)).join(' × ')} mm)` });
    for (const part of b.parts.filter((x) => x.overhangArea > 50)) out.push({ level: 'warn', group: 'Tiles', tab: 'print', select: { kind: 'part', name: part.name }, text: `${part.name} has ${part.overhangArea.toFixed(0)} mm² of overhang steeper than 45°` });
    for (const w of b.warnings) out.push({ level: 'warn', group: 'Tiles', tab: 'print', text: w });
  }
  // the fit's own warnings with a place on the board (too little room under a bridge): from the
  // build, or the preview's fit before one
  const placed = (b && !b.testFit ? b : app.preview)?.placedWarnings ?? [];
  for (const w of placed) {
    const f = w.fix;
    out.push({ level: 'warn', group: 'Terrain fit', tab: 'fit', text: w.text, where: w.where, fix: f ? { label: f.label, run: () => app.edit(['settings'], (q) => { Object.assign(q.fit, f.fit); }) } : undefined });
  }
  const groups = ['Track', 'Scenery', 'Terrain fit', 'Tunnels', 'Tiles'];
  return out.sort((x, y) => groups.indexOf(x.group) - groups.indexOf(y.group) || (x.level === y.level ? 0 : x.level === 'bad' ? -1 : 1));
}
