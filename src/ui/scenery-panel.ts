import type { App } from './state';
import type { Editor2D } from './editor2d';
import { el, h3, hint, numRow, textRow, selRow, chkRow, btn } from './forms';
import { roadLine, Area, AreaKind, AREA_KINDS, Sidewalks, areaSize, areaOutline, laneWidth, sidewalkDefault, corridor, polylineLength, signedArea, isRiver, riverWidthDefault, riverDepth, riverFallMin, hasInset, WATER_DROP, insetOf, defaultInset, WATER_INSET_SHARE } from '../scenery/areas';
import { coverage, kindOrder } from '../scenery/checks';
import { roadEarthworks, ROAD_MAX_GRADE, riverOf, waterLevelsCached } from '../scenery/flatten';
import { roadJunctions, Junction } from '../scenery/junctions';
import { gradeProblems, gradeText } from './warnings';
import { uid, Vec2, Vec3 } from '../core';
import type { PlacedModel } from '../project/types';
import { modelFootprint } from './modelutil';
import { BRIDGE_STYLES, BridgeStyle, bridgeStyleOf } from '../terrain/fit';

type Nodes = (Node | null)[];

export interface SceneryHost {
  app: App;
  ed: Editor2D;
  render: () => void;
  /** Place a box model of this kind with this footprint. */
  placeBox: (name: string, size: Vec3, pos: Vec2, rotDeg: number, kind: AreaKind) => void;
  /** Import an STL / 3MF / OBJ model and place it. */
  importModel: () => void;
  /** Settings for the selected model. */
  modelForm: (m: PlacedModel) => Nodes;
}

const swatch = (k: AreaKind) => el('span', { class: 'kind-swatch', style: `background: var(${AREA_KINDS[k].token}, ${AREA_KINDS[k].color})` });

/** Format a board area (mm²) as cm² and in scale units. */
function sizeText(mm2: number, ratio: number): string {
  const scaleM2 = (mm2 * ratio * ratio) / 1e6;
  return `${(mm2 / 100).toFixed(0)} cm² · ${scaleM2 >= 10000 ? `${(scaleM2 / 10000).toFixed(2)} ha` : `${scaleM2.toFixed(0)} m²`} scale`;
}

/** Smallest bounding rectangle aligned with the polygon's longest edge: centre, size and heading. */
export function footprintBox(pts: Vec2[]): { c: Vec2; w: number; l: number; rot: number } {
  let best = 0, ang = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L > best) { best = L; ang = Math.atan2(b[1] - a[1], b[0] - a[0]); }
  }
  const c = Math.cos(-ang), s = Math.sin(-ang);
  const r = pts.map(([x, y]) => [x * c - y * s, x * s + y * c] as Vec2);
  const x0 = Math.min(...r.map((p) => p[0])), x1 = Math.max(...r.map((p) => p[0])), y0 = Math.min(...r.map((p) => p[1])), y1 = Math.max(...r.map((p) => p[1]));
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, ci = Math.cos(ang), si = Math.sin(ang);
  return { c: [mx * ci - my * si, mx * si + my * ci], w: x1 - x0, l: y1 - y0, rot: (ang * 180) / Math.PI };
}

export function sceneryTab(h: SceneryHost): Nodes {
  const { app, ed } = h, p = app.project, ratio = app.cat.ratio;
  const drawing = ed.tool === 'area';
  const arm = (k: AreaKind, lanes?: 1 | 2) => { ed.armArea(k, lanes); h.render(); };
  const isActive = (k: AreaKind, lanes?: 1 | 2) => drawing && ed.areaKind === k && (lanes === undefined || ed.areaLanes === lanes);
  const kb = (k: AreaKind, label: string, lanes?: 1 | 2) =>
    el('button', { class: isActive(k, lanes) ? 'active' : '', onclick: () => arm(k, lanes), title: `Draw ${label.toLowerCase()}` }, swatch(k), label);
  const out: Nodes = [
    h3('Draw on the plan'),
    el('div', { class: 'area-palette' },
      kb('building', 'Building'), kb('road', 'Road · 1 lane', 1), kb('road', 'Road · 2 lanes', 2), kb('foliage', 'Foliage'),
      kb('water', 'Lake / pond'), kb('river', 'River'), kb('field', 'Field'), kb('other', 'Other')),
    hint(!drawing ? 'Pick a kind, then draw on the 2D plan. Roads, rivers, water and foliage are smooth curves; buildings, fields and others have straight sides. Where the track crosses a river or lake it becomes a bridge.'
      : ed.areaKind === 'river'
        ? 'Click along the river’s course; drag as you click to bend it. The water runs downhill from the higher end and carves its bed through any rise on the way. Double-click or Enter finishes, Esc stops drawing.'
      : AREA_KINDS[ed.areaKind].shape === 'path'
        ? 'Click along the road’s centre line; drag as you click to bend it. Points snap to other roads: end on another road’s end to join them, or on its side for a T-junction; draw across one for a crossroads. Double-click or Enter finishes, Esc stops drawing.'
        : AREA_KINDS[ed.areaKind].curve
          ? 'Drag to sketch the outline freehand, or click points (drag as you click to bend the curve) and click the first point to close it. Esc stops drawing.'
          : 'Drag a rectangle, or click corners one by one and double-click (or click the first corner) to close the shape. Points snap to the track, the board and other areas. Esc stops drawing.'),
    drawing ? el('div', { class: 'btns' }, btn('Stop drawing', () => { ed.setTool('select'); h.render(); })) : null,
    el('div', { class: 'btns' }, btn('Import a model (STL / 3MF / OBJ)…', () => h.importModel(), 'primary')),
    hint('Imported models are listed as Other; pick a kind for them in their settings.'),
  ];

  // list, grouped by kind: drawn areas and placed models together
  const areas = p.areas, models = p.models.placed;
  const issues = ed.areaIssues();
  const sel = app.selection?.kind === 'area' ? areas.find((x) => x.id === (app.selection as { id: string }).id) : undefined;
  const selModel = app.selection?.kind === 'model' ? models.find((x) => x.id === (app.selection as { id: string }).id) : undefined;
  const total = areas.length + models.length;
  const junctions = roadJunctions(areas, ratio);
  const tooSteep = new Map(gradeProblems(app).map((r) => [r.id, r]));
  const nameOf = (id: string) => areas.find((a) => a.id === id)?.name ?? '?';
  const meets = (a: Area) => junctions.filter((j) => j.roads.includes(a.id)).map((j: Junction) => {
    const other = nameOf(j.roads.find((id) => id !== a.id)!);
    return j.kind === 'join' ? `joins ${other}` : j.kind === 'cross' ? `crosses ${other}` : j.main === a.id ? `${other} meets it (T)` : `meets ${other} (T)`;
  });
  out.push(h3(`Scenery (${total})`));
  if (!total) out.push(el('div', { class: 'muted' }, 'Nothing planned yet. Pick a kind above and draw on the 2D plan, or import a model.'));
  for (const k of kindOrder) {
    const list = areas.filter((a) => a.kind === k), mlist = models.filter((m) => (m.kind ?? 'other') === k);
    if (!list.length && !mlist.length) continue;
    out.push(el('div', { class: 'area-group' }, swatch(k), `${AREA_KINDS[k].label} (${list.length + mlist.length})`),
      el('div', { class: 'list' }, ...mlist.map((m) => {
        const fp = modelFootprint(app, m);
        return el('div', { class: `item ${selModel?.id === m.id ? 'selected' : ''}`, onclick: () => { app.select({ kind: 'model', id: m.id }); } },
          el('strong', {}, m.name), el('span', { class: 'tag' }, 'model'),
          el('div', { class: 'muted' }, `${fp ? sizeText(Math.abs(signedArea(fp)), ratio) : 'model'}${m.mode === 'sub' ? ' · cut out' : ''}${m.separate ? ' · separate part' : ''}${m.flatten ? ' · ground levelled' : ''}`));
      }), ...list.map((a) => {
        const worst = issues.filter((x) => x.area === a.id).sort((x, y) => (x.level === 'bad' ? -1 : y.level === 'bad' ? 1 : 0))[0];
        return el('div', { class: `item ${sel?.id === a.id ? 'selected' : ''}`, onclick: () => { app.select({ kind: 'area', id: a.id }); } },
          el('strong', {}, a.name), el('div', { class: 'muted' }, isRiver(a)
            ? `${(polylineLength(roadLine(a, ratio)) / 10).toFixed(0)} cm long · ${corridor(a, ratio).road.toFixed(0)} mm wide · water ${riverDepth(a, ratio)} mm below the banks${fallsText(app, a)}`
            : a.shape === 'path'
            ? `${(polylineLength(roadLine(a, ratio)) / 10).toFixed(0)} cm long · ${(corridor(a, ratio).left + corridor(a, ratio).right).toFixed(0)} mm wide${a.flatten ? ' · graded' : ''}`
            : `${sizeText(areaSize(a, ratio), ratio)}${a.flatten ? ' · flattened' : ''}`),
          a.shape === 'path' && !isRiver(a) && meets(a).length ? el('div', { class: 'muted' }, meets(a).join(' · ')) : null,
          tooSteep.has(a.id) ? el('div', { class: 'issue warn' }, `Has to climb ${(tooSteep.get(a.id)!.steepest * 100).toFixed(0)}% in places (grade ${(tooSteep.get(a.id)!.limit * 100).toFixed(0)}%)`) : null,
          worst && worst.level !== 'info' ? el('div', { class: `issue ${worst.level}` }, worst.text) : null,
          a.shape === 'path' && earthworksBig(roadEarthworks(app.terrain, a), ratio) ? el('div', { class: 'issue warn' }, deepText(a, roadEarthworks(app.terrain, a))) : null);
      })));
  }
  if (sel) out.push(...areaForm(h, sel));
  if (selModel) out.push(...h.modelForm(selModel));

  // checks
  const deep = areas.filter((a) => a.shape === 'path').map((a) => ({ a, ew: roadEarthworks(app.terrain, a) })).filter((x) => earthworksBig(x.ew, ratio));
  const shown = [...issues.filter((x) => x.level !== 'info' || x.text.includes('level crossing') || x.text.includes('bridge')), ...deep.map((x) => ({ area: x.a.id, level: 'warn' as const, text: deepText(x.a, x.ew) })),
    ...[...tooSteep.values()].map((r) => ({ area: r.id, level: 'warn' as const, text: `${gradeText(r)}. Raise its grade, or move where it meets them.` }))];
  if (areas.length) {
    out.push(h3('Checks'),
      shown.length ? el('ul', {}, ...shown.map((x) => el('li', { class: `issue ${x.level}` }, x.text))) : el('div', { class: 'good' }, 'No problems with the planned areas'));
  }
  // coverage
  if (total) {
    // models count by their footprints
    const footprints: Area[] = models.flatMap((m) => { const fp = modelFootprint(app, m); return fp ? [{ id: m.id, name: m.name, kind: m.kind ?? 'other', shape: 'polygon' as const, pts: fp, flatten: false }] : []; });
    const all = [...areas, ...footprints];
    const cv = coverage(all, app.board.rings, ratio);
    out.push(h3('Map coverage'),
      el('div', { class: 'coverage-bar', role: 'img', 'aria-label': `${(cv.total * 100).toFixed(0)}% of the board planned` },
        ...kindOrder.filter((k) => cv.byKind[k]).map((k) => el('span', { title: `${AREA_KINDS[k].label} ${((cv.byKind[k] ?? 0) * 100).toFixed(1)}%`, style: `width:${Math.min(100, (cv.byKind[k] ?? 0) * 100)}%;background:var(${AREA_KINDS[k].token}, ${AREA_KINDS[k].color})` }))),
      el('table', {}, el('tr', {}, el('th', {}, 'Kind'), el('th', { class: 'num' }, 'Count'), el('th', { class: 'num' }, 'Board')),
        ...kindOrder.filter((k) => cv.byKind[k] !== undefined).map((k) => el('tr', {}, el('td', {}, swatch(k), AREA_KINDS[k].label),
          el('td', { class: 'num' }, String(all.filter((a) => a.kind === k).length)), el('td', { class: 'num' }, `${((cv.byKind[k] ?? 0) * 100).toFixed(1)}%`)))),
      el('div', { class: 'muted' }, `${Math.min(100, cv.total * 100).toFixed(0)}% of the board is planned (overlapping areas count twice).`));
  }
  return out;
}

/** ' · 2 waterfalls' for the list (cached per river until the areas or terrain change). */
const fallsCache = new Map<string, string>();
function fallsText(app: SceneryHost['app'], a: Area): string {
  const key = `${a.id}:${app.areasVersion}:${app.terrainVersion}:${app.layoutVersion}`;
  let t = fallsCache.get(key);
  if (t === undefined) {
    const n = a.falls === false ? 0 : riverOf(app.terrain, app.project.areas, a, app.cat.ratio, app.waterCaps).falls.length;
    t = n ? ` · ${n} waterfall${n > 1 ? 's' : ''}` : '';
    if (fallsCache.size > 200) fallsCache.clear();
    fallsCache.set(key, t);
  }
  return t;
}

const deepText = (a: Area, ew: { cut: number; fill: number }) =>
  `${a.name} ${ew.cut >= ew.fill ? `cuts ${ew.cut.toFixed(0)} mm into the ground` : `is built up ${ew.fill.toFixed(0)} mm above the ground`} at its deepest. A steeper grade (now ${a.grade ?? ROAD_MAX_GRADE * 100}%) or a route round the hill keeps the banks smaller.`;

/** A road whose bed is more than ~15 mm (N) below or above the ground needs big banks. */
const earthworksBig = (ew: { cut: number; fill: number }, ratio: number) => Math.max(ew.cut, ew.fill) > 15 * (160 / ratio);

function areaForm(h: SceneryHost, a: Area): Nodes {
  const { app, ed } = h, ratio = app.cat.ratio;
  const set = (fn: (q: Area) => void) => app.edit(['areas'], (p) => { const x = p.areas.find((y) => y.id === a.id); if (x) fn(x); });
  const sameShape = (Object.keys(AREA_KINDS) as AreaKind[]).filter((k) => AREA_KINDS[k].shape === a.shape);
  const levelIn = el('input', { type: 'number', step: 'any', placeholder: 'automatic', value: a.level === undefined ? '' : String(+a.level.toFixed(2)) }) as HTMLInputElement;
  levelIn.onchange = () => { const v = parseFloat(levelIn.value); set((q) => { q.level = Number.isFinite(v) ? v : undefined; }); };
  const notes = el('textarea', { class: 'notes', placeholder: 'Models to place, colours, ideas…' }, a.notes ?? '') as HTMLTextAreaElement;
  notes.onchange = () => set((q) => { q.notes = notes.value || undefined; });
  const out: Nodes = [
    h3(`Selected area: ${a.name}`),
    textRow('Name', a.name, (v) => set((q) => { q.name = v || q.name; })),
    selRow<AreaKind>('Kind', a.kind, sameShape.map((k) => [k, AREA_KINDS[k].label]), (v) => set((q) => { q.kind = v; q.flatten = AREA_KINDS[v].flatten; })),
    chkRow(isRiver(a) ? 'Curved course' : a.shape === 'path' ? 'Curved road' : 'Curved outline', !!a.curve, (v) => set((q) => { q.curve = v || undefined; }),
      a.curve ? 'Drag the round handles on the plan to bend the curve (Alt-drag moves one side only). Double-click a point to switch it between smooth and a sharp corner.' : 'Straight lines between the points.'),
  ];
  if (isRiver(a)) {
    const prof = riverOf(app.terrain, app.project.areas, a, ratio, app.waterCaps);
    const zs = prof.downstream === 1 ? prof.z : [...prof.z].reverse();
    out.push(
      numRow('River width', corridor(a, ratio).road, (v) => set((q) => { q.width = Math.max(4, v); }), { unit: 'mm', hint: `Default ${riverWidthDefault(ratio)} mm.` }),
      numRow('Water below the banks', riverDepth(a, ratio), (v) => set((q) => { q.depth = Math.min(40, Math.max(0.5, v)); }), { unit: 'mm', hint: 'How far the water surface sits below the ground it runs through. Through a rise the river cuts deeper, since water never runs uphill.' }),
      chkRow('Carve the river bed', a.flatten, (v) => set((q) => { q.flatten = v; }), 'Cuts a level water surface into the terrain, with banks at the Fit tab’s bank angle.'),
      selRow<'ease' | 'falls'>('Where it flows in', a.mouth ?? 'ease', [['ease', 'Eases down to the water'], ['falls', 'Waterfall at the shore']], (v) => set((q) => { q.mouth = v === 'ease' ? undefined : v; }),
        'How it meets the lake or river it runs into. Eases: it slopes gently down to that water (a stream between two waters grades evenly from one to the other). Waterfall: it keeps its level right to the shore and falls in; coming from a lake or river, it holds that water’s level all the way, like a mill race.'),
            chkRow('Waterfalls', a.falls !== false, (v) => set((q) => { q.falls = v ? undefined : false; }), 'Where the river runs down a steep slope it drops in one step instead, with a gorge carved below the lip.'),
      a.falls !== false ? numRow('Waterfall where steeper than', a.fallGrade ?? 25, (v) => set((q) => { q.fallGrade = Math.min(200, Math.max(5, v)); }), { unit: '%', hint: `A steeper stretch that drops at least ${riverFallMin(ratio)} mm becomes a waterfall. Lower makes more, smaller falls.` }) : null,
      el('div', { class: 'muted' }, `Flows ${prof.downstream === 1 ? 'from its first point to its last' : 'from its last point to its first'}; water drops from ${zs[0].toFixed(1)} to ${zs[zs.length - 1].toFixed(1)} mm above the board. Track crossing it becomes a bridge.`),
      prof.falls.length ? el('div', { class: 'muted' }, `${prof.falls.length === 1 ? 'One waterfall' : `${prof.falls.length} waterfalls`}: ${prof.falls.map((f) => `${(f.top - f.bottom).toFixed(0)} mm`).join(', ')} high.${insetOf(a, ratio) > 0 ? ` ${prof.falls.length === 1 ? 'Its face is' : 'Their faces are'} set back ${insetOf(a, ratio)} mm into the cliff (the river's inset), so a printed or resin waterfall can drop in with its face at the lip.` : ''}`) : null,
    );
  } else if (a.shape === 'path') {
    const c = corridor(a, ratio);
    out.push(
      selRow('Lanes', String(a.lanes ?? 2) as '1' | '2', [['1', '1 lane'], ['2', '2 lanes']], (v) => set((q) => { q.lanes = v === '1' ? 1 : 2; q.width = laneWidth(q.lanes, ratio); })),
      numRow('Road width', c.road, (v) => set((q) => { q.width = Math.max(5, v); }), { unit: 'mm', hint: `Lane presets: 1 lane ${laneWidth(1, ratio)} mm, 2 lanes ${laneWidth(2, ratio)} mm (shoulders included).` }),
      selRow<Sidewalks>('Sidewalks', a.sidewalks ?? 'none', [['none', 'None'], ['left', 'Left side'], ['right', 'Right side'], ['both', 'Both sides']], (v) => set((q) => { q.sidewalks = v; q.sidewalkWidth ??= sidewalkDefault(ratio); }),
        'Left and right as you look along the direction the road was drawn.'),
      a.sidewalks && a.sidewalks !== 'none' ? numRow('Sidewalk width', a.sidewalkWidth ?? sidewalkDefault(ratio), (v) => set((q) => { q.sidewalkWidth = Math.max(1, v); }), { unit: 'mm' }) : null,
      chkRow('Grade the ground', a.flatten, (v) => set((q) => { q.flatten = v; }), 'Gives the road a smooth bed, level across its width, with banks at the Fit tab’s bank angle either side.'),
    );
    const bridged = app.preview?.fit.roadBridges?.some((r) => r.road === a.id);
    if (bridged || app.project.areas.some((w) => w.kind === 'water' || w.kind === 'river')) {
      const dflt = BRIDGE_STYLES.find(([k]) => k === bridgeStyleOf(app.project.fit))![1];
      out.push(selRow<BridgeStyle | 'default'>('Bridge style', a.bridgeStyle ?? 'default', [['default', `Same as track bridges (${dflt})`], ...BRIDGE_STYLES], (v) => set((q) => { q.bridgeStyle = v === 'default' ? undefined : v; }),
        bridged ? 'How the bridge carrying this road over the water is built.' : 'Used if this road crosses a river or lake (it is carried over on a bridge).'));
    }
    if (a.flatten && a.level === undefined) {
      const ew = roadEarthworks(app.terrain, a);
      out.push(numRow('Steepest grade', a.grade ?? ROAD_MAX_GRADE * 100, (v) => set((q) => { q.grade = Math.min(60, Math.max(1, v)); }), { unit: '%', hint: 'Real roads rarely go over 8–10%. A steeper grade follows hills more closely; a gentler one cuts deeper into rises and builds up over dips.' }),
        el('div', { class: earthworksBig(ew, ratio) ? 'warn' : 'muted' }, `Cuts up to ${ew.cut.toFixed(0)} mm into the ground and builds up to ${ew.fill.toFixed(0)} mm above it.`));
    }
  } else {
    out.push(chkRow('Flatten the ground', a.flatten, (v) => set((q) => { q.flatten = v; }), a.kind === 'water' ? `Lowers the water surface ${WATER_DROP} mm below the ground around it.` : 'Gives models a level base; the edges ease into the terrain.'));
  }
  if (a.flatten && hasInset(a)) {
    const inset = insetOf(a, ratio), dflt = defaultInset(a, ratio);
    const insetHint = a.kind === 'road'
      ? 'Sinks the whole road (and its sidewalks) this far below its graded surface, with straight sides, so a printed road plate or paving can drop in. 0 (the default) prints the road surface itself.'
      : `How deep the bed goes below the banks in the middle. It's dished, deepest in the middle and rising to the water's edge, so you can pour resin and place rocks or models in it.${a.kind === 'river' ? ' Waterfalls are set back into the cliff by the same amount, for a printed or resin waterfall.' : ''} Anything up to ${a.kind === 'river' ? riverDepth(a, ratio) : WATER_DROP} mm (the water's own depth below the banks) leaves a flat bed at the water surface. By default ${Math.round(WATER_INSET_SHARE * 100)}% of its width: ${dflt} mm here.`;
    out.push(numRow('Inset into the ground', inset, (v) => set((q) => { const c = Math.min(60, Math.max(0, v)); q.inset = Math.abs(c - dflt) < 0.05 ? undefined : c; }), { unit: 'mm', hint: insetHint }),
      a.inset !== undefined && Math.abs(a.inset - dflt) >= 0.05 ? el('div', { class: 'btns' }, btn(`Back to the default (${dflt} mm)`, () => set((q) => { q.inset = undefined; }))) : null);
    if (a.kind !== 'road' && inset > (a.kind === 'river' ? riverDepth(a, ratio) : WATER_DROP)) {
      out.push(
        selRow<'shelf' | 'bowl'>('Bed shape', a.bedShape ?? 'shelf', [['shelf', 'Shallow shelf, then a drop-off'], ['bowl', 'Even bowl']], (v) => set((q) => { q.bedShape = v === 'shelf' ? undefined : v; }),
          'Shelf: a shallow margin slopes gently out from the bank, then drops off into a deeper middle, like most rivers and ponds. Bowl: one even, rounded hollow.'),
        chkRow('Erosion texture', a.erosion !== false, (v) => set((q) => { q.erosion = v ? undefined : false; }),
          a.kind === 'river' ? 'Scour streaks along the flow and small pits in the bed, deepest in the channel and fading out towards the banks. It shows through clear resin.' : 'Ripples and hollows on the bed, deepest in the middle and fading out towards the shore. It shows through clear resin.'),
      );
    }
    if (a.kind !== 'road') {
      const surf = isRiver(a) ? riverOf(app.terrain, app.project.areas, a, ratio, app.waterCaps).z : [waterLevelsCached(app.terrain, app.project.areas, ratio, Math.max(2, app.terrain.cell), app.waterCaps).lakes.find((l) => l.id === a.id)?.level ?? NaN];
      const dish = Math.max(0, inset - (a.kind === 'river' ? riverDepth(a, ratio) : WATER_DROP));
      const lo = Math.min(...surf), hi = Math.max(...surf);
      if (Number.isFinite(lo)) out.push(el('div', { class: 'muted' }, `Water surface (fill resin to here): ${hi - lo > 0.05 ? `${hi.toFixed(1)} to ${lo.toFixed(1)}` : lo.toFixed(1)} mm above the board.${dish > 0 ? ` The bed is ${dish.toFixed(1)} mm below that in the middle.` : ''}`));
    }
    // an older project may have a fixed level on it: show it so it can be cleared
    if (a.level !== undefined) out.push(el('div', { class: 'row' }, el('label', {}, 'Fixed level (older setting)'), el('div', { class: 'btns' }, el('span', {}, `${a.level.toFixed(1)} mm above the board`), btn('Clear', () => set((q) => { q.level = undefined; })))));
  } else if (a.flatten) out.push(el('div', { class: 'row' }, el('label', {}, 'Level (mm above board)'), levelIn, hint('Leave empty to use the ground already there.')));
  out.push(el('div', { class: 'row' }, el('label', {}, 'Notes'), notes));
  const btns: Node[] = [];
  if (a.shape === 'polygon' && a.pts.length >= 3) btns.push(btn('Place a model here', () => {
    const b = footprintBox(areaOutline(a, ratio));
    const height = Math.round((a.kind === 'building' ? 25 : 10) * (160 / ratio));
    h.placeBox(a.name, [Math.max(2, b.w), Math.max(2, b.l), height], b.c, b.rot, a.kind);
  }));
  if (a.shape === 'path' && !isRiver(a)) btns.push(btn('Reverse direction', () => set((q) => { q.pts.reverse(); if (q.handles) q.handles = q.handles.reverse().map((h) => (h ? [h[1], h[0]] : null)); if (q.sidewalks === 'left') q.sidewalks = 'right'; else if (q.sidewalks === 'right') q.sidewalks = 'left'; })));
  btns.push(
    btn('Duplicate', () => { const c: Area = { ...structuredClone(a), id: uid('area'), name: `${a.name} copy`, pts: a.pts.map(([x, y]) => [x + 20, y - 20] as Vec2) }; app.edit(['areas'], (q) => q.areas.push(c)); app.select({ kind: 'area', id: c.id }); }),
    btn('Delete', () => { ed.deleteSelection(); }),
  );
  out.push(el('div', { class: 'btns' }, ...btns),
    hint('Drag the area to move it, drag a corner to reshape it, double-click an edge to add a corner. Delete removes it.'));
  return out;
}
