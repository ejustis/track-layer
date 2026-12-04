import type { App, Selection } from './state';
import type { Editor2D } from './editor2d';
import type { TrainSim } from '../sim/sim';
import type { TabId } from './panels';
import { worldPieces } from '../track/layout';
import { roadEarthworks, RoadGrade, RiverHeld, BridgeClash } from '../scenery/flatten';
import { MAX_JOINT_BREAK } from '../terrain/grade';

export interface Warning {
  level: 'bad' | 'warn';
  /** Heading it's listed under. */
  group: 'Track' | 'Scenery' | 'Tunnels' | 'Terrain fit' | 'Tiles';
  text: string;
  /** Where to go to fix it. */
  tab: TabId;
  select?: Selection;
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
      list.push({ level: 'warn', group: 'Scenery', tab: 'scenery', select: { kind: 'area', id: a.id },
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
    for (const o of chk.overlaps) out.push({ level: 'bad', group: 'Track', tab: 'track', select: pieceSel(o.a), text: `${wps[o.a]?.placed.piece} and ${wps[o.b]?.placed.piece} overlap` });
    for (const o of chk.outside) out.push({ level: 'bad', group: 'Track', tab: 'track', select: pieceSel(o.piece), text: `${wps[o.piece]?.placed.piece} is off the board or within ${p.board.trackMargin} mm of its edge` });
    if (chk.openEnds.length) out.push({ level: 'warn', group: 'Track', tab: 'track', text: `${chk.openEnds.length} open end${chk.openEnds.length === 1 ? '' : 's'}: the track doesn't close` });
    const short = chk.inventory.rows.filter((r) => r.short > 0);
    if (short.length) out.push({ level: 'warn', group: 'Track', tab: 'track', text: `More pieces than you own: ${short.map((r) => `${r.short} × ${r.piece}`).join(', ')}` });
    // the grade: a joint where the change of grade is more than the joiners take
    const rise = (app.build ?? app.preview)?.fit.rise;
    if (rise && rise.worstBreak > MAX_JOINT_BREAK + 1e-4) out.push({ level: 'warn', group: 'Track', tab: 'fit', text: `The grade changes by ${(rise.worstBreak * 100).toFixed(1)}% at a rail joint (more than ${(MAX_JOINT_BREAK * 100).toFixed(0)}%): the piece either side may not sit flat in its seat. Lower the steepest grade, or smooth the ground there.` });
  }
  // scenery
  for (const x of ed.areaIssues()) {
    if (x.level === 'info') continue;
    out.push({ level: x.level, group: 'Scenery', tab: 'scenery', select: { kind: 'area', id: x.area }, text: x.text });
  }
  out.push(...earthworkWarnings(app));
  for (const r of gradeProblems(app)) {
    out.push({ level: 'warn', group: 'Scenery', tab: 'scenery', select: { kind: 'area', id: r.id }, text: gradeText(r) });
  }
  for (const c of bridgeClashes(app)) {
    out.push({ level: 'bad', group: 'Scenery', tab: 'scenery', select: { kind: 'area', id: c.road }, text: clashText(c) });
  }
  for (const r of heldRivers(app)) {
    out.push({ level: 'warn', group: 'Scenery', tab: 'scenery', select: { kind: 'area', id: r.road }, text: heldText(r) });
  }
  // fit preview
  if (app.previewState.error) out.push({ level: 'bad', group: 'Terrain fit', tab: 'fit', text: `The fit preview failed: ${app.previewState.error}` });
  // tunnels (needs the fit preview)
  const rep = app.preview ? sim.clearance() : null;
  for (const t of rep?.tunnels ?? []) {
    const name = `Tunnel ${t.index + 1}`;
    if (!t.fits) out.push({ level: 'bad', group: 'Tunnels', tab: 'preview', text: `${name} is too tight for the ${t.needBy} (needs ${t.need.toFixed(1)} mm each side, bore gives ${t.bore.toFixed(1)} mm)` });
    if (t.tooTall) out.push({ level: 'bad', group: 'Tunnels', tab: 'preview', text: `${name} is too low for the train` });
    if (t.thinRoof) out.push({ level: 'warn', group: 'Tunnels', tab: 'fit', text: `${name}'s roof is only ${Math.max(0, t.roof).toFixed(1)} mm thick (minimum ${p.fit.roofMin} mm)` });
  }
  // built tiles
  const b = app.build;
  if (b && !b.testFit) {
    for (const part of b.parts.filter((x) => !x.fits)) out.push({ level: 'bad', group: 'Tiles', tab: 'print', select: { kind: 'part', name: part.name }, text: `${part.name} doesn't fit the printer (${part.size.map((v) => v.toFixed(0)).join(' × ')} mm)` });
    for (const part of b.parts.filter((x) => x.overhangArea > 50)) out.push({ level: 'warn', group: 'Tiles', tab: 'print', select: { kind: 'part', name: part.name }, text: `${part.name} has ${part.overhangArea.toFixed(0)} mm² of overhang steeper than 45°` });
    for (const w of b.warnings) out.push({ level: 'warn', group: 'Tiles', tab: 'print', text: w });
  }
  const groups = ['Track', 'Scenery', 'Terrain fit', 'Tunnels', 'Tiles'];
  return out.sort((x, y) => groups.indexOf(x.group) - groups.indexOf(y.group) || (x.level === y.level ? 0 : x.level === 'bad' ? -1 : 1));
}
