import type { App } from './state';
import type { Editor2D } from './editor2d';
import type { View3D } from './view3d';
import { askConfirm, askText, showMessage } from './dialogs';
import { el, h3, hint, numRow, textRow, selRow, chkRow, sliderRow, btn, pickFile, download } from './forms';
import { parseInventory, Scale, TurnoutDef } from '../catalog/catalog';
import { checkLayout, worldPieces, SectionMode } from '../track/layout';
import { autoLoop, hybridFill, Template, Candidate } from '../track/solver';
import { defaultProject } from '../project/defaults';
import { DEMOS } from '../project/demos';
import type { CornerStyle } from '../board/board';
import { boardFromSVG, boardFromDXF, boardFromMesh } from '../board/import';
import { readMeshFile } from '../geometry/io';
import { manifoldFromTriMesh } from '../geometry/mesh';
import { decodeHeightmapFile } from '../terrain/imports';
import { packFloats, packMesh } from '../project/store';
import { uid, Vec3, dist, distToSegment, Vec2 } from '../core';
import { AREA_KINDS, AreaKind, isRoad } from '../scenery/areas';
import type { PlacedModel, ModelShape, JointStyle, FixingStyle } from '../project/types';
import { sample } from '../terrain/heightgrid';
import { desertNoise, defaultNoise } from '../terrain/noise';
import { levelsFor, defaultFit, defaultBankBlend, bridgeSettings, TunnelObject, BridgeObject, BridgeStyle, BRIDGE_STYLES, bridgeStyleOf, underDeckFor } from '../terrain/fit';
import { MAX_GRADE_LIMIT, MAX_JOINT_BREAK, steepestTrackGrade } from '../terrain/grade';
import { worldPieces as worldPiecesOf } from '../track/layout';
import { localBounds, worldCorners, pruneLibrary } from './modelutil';
import { sampleSeg } from '../track/geometry';
import { icon, IconName } from './icons';
import { Tour, STAGE_INFO } from './guide';
import type { GuideState } from '../project/types';
import { exportZip, exportTestZip, partsList, drawAssemblyMap } from '../export/exporter';
import { NOZZLES, recommend, estimate, formatGrams, formatHours, DENSITY, Material } from '../pipeline/filament';
import { compareProjects } from '../project/snapshots';
import { migrate } from '../project/store';
import { openChangelog } from './changelog';
import { isFirstVisit } from './visits';
import { APP_VERSION } from '../version';
import { sceneryTab } from './scenery-panel';
import { previewTab } from './preview-panel';
import type { FitMode } from '../terrain/heightgrid';

type Nodes = (Node | null)[];

export type TabId = 'project' | 'board' | 'terrain' | 'track' | 'scenery' | 'fit' | 'preview' | 'print' | 'export';

const TABS: [TabId, string][] = [['project', 'Project'], ['board', 'Board'], ['terrain', 'Terrain'], ['track', 'Track'], ['scenery', 'Scenery'], ['fit', 'Fit'], ['preview', 'Preview'], ['print', 'Finalize'], ['export', 'Export']];

export class Panels {
  tab: TabId = 'project';
  readonly tour = new Tour();
  private footerEl = document.getElementById('guide-footer');
  private serial = -1;
  private candidates: Candidate[] = [];
  private template: Template = 'oval';
  private compareId: string | null = null;
  private pendingBoard: import('../board/board').Board & { name: string } | null = null;
  private trackOffset = 20;
  private paper: 'a4' | 'letter' = 'a4';
  private mapURL = '';

  /** Called when a tab is picked or a guide starts (main uses it to expand a collapsed sidebar). */
  onTabPicked: () => void = () => {};
  /** Called whenever the shown tab changes (main switches to 3D for the Preview tab). */
  onTabShown: (t: TabId) => void = () => {};

  constructor(private app: App, private ed: Editor2D, public v3: View3D, private tabsEl: HTMLElement, private panelEl: HTMLElement) {
    this.renderTabs();
    app.on((k) => {
      const relevant: Record<TabId, string[]> = {
        project: ['project', 'snapshots'], board: ['board', 'project'], terrain: ['terrain', 'project'],
        track: ['layout', 'selection', 'project', 'settings'], scenery: ['areas', 'models', 'selection', 'project', 'layout', 'board', 'terrain', 'preview'], fit: ['settings', 'preview', 'build', 'project', 'selection'],
        preview: ['sim', 'layout', 'project', 'selection', 'preview', 'settings'], print: ['build', 'settings', 'estimate', 'project', 'selection'], export: ['build', 'project', 'estimate'],
      };
      if (this.app.projectSerial !== this.serial) { this.resume(); return; }
      if (relevant[this.tab].some((r) => k.has(r as any))) this.render();
    });
    this.render();
  }

  show(t: TabId) {
    const prevTab = this.tab;
    this.tab = t;
    if (t !== 'print' && this.app.testPair) { this.app.testPair = null; this.app.changed(['selection']); }
    const g = this.guide;
    const first = !g.seen.includes(t);
    if (first) g.seen.push(t);
    if (g.tab !== t || first) { g.tab = t; this.app.guideChanged(); }
    this.renderTabs(); this.render();
    this.panelEl.scrollTop = 0;
    if (prevTab !== t || first) this.onTabShown(t);
    // the guide opens by itself only on someone's very first visit (the Tour button replays it any time)
    if (first && g.auto && isFirstVisit()) this.startTour(); else if (prevTab !== t) this.tour.close();
  }

  /** Guided-setup progress, kept in the project. Older projects get one with automatic guides off. */
  get guide(): GuideState {
    return (this.app.project.guide ??= { tab: 'project', seen: [], auto: false });
  }

  /** Open the current project where the user left it: a new project starts on Project with its guide. */
  resume() {
    this.serial = this.app.projectSerial;
    if (this.guide.tab === 'models') this.guide.tab = 'scenery'; // the Models tab is now part of Scenery
    const t = this.guide.tab as TabId;
    this.show(TABS.some(([id]) => id === t) ? t : 'project');
  }

  startTour() {
    this.onTabPicked();
    const i = TABS.findIndex(([id]) => id === this.tab), label = TABS[i][1], next = TABS[i + 1];
    this.tour.start(label, [
      { target: '#tabs', title: `Step ${i + 1} of ${TABS.length}: ${label}`, body: i === 0
        ? 'Building a layout goes left to right through these tabs, from Project to Export. A tick marks each stage you have visited, and you can jump back to any of them.'
        : `You’re on the ${label} stage. Ticks show the stages you’ve already visited; click any tab to go back to it.` },
      { target: '#panel', title: 'What happens here', body: STAGE_INFO[this.tab] },
      { target: '#guide-footer', title: next ? 'When you’re ready' : 'That’s everything', body: next
        ? `Press Next to move on to ${next[1]}. The Tour button at the top replays this guide on any tab.`
        : 'This is the last stage. The Tour button at the top replays this guide on any tab.' },
    ]);
  }

  private renderTabs() {
    const seen = this.guide.seen;
    this.tabsEl.replaceChildren(...TABS.map(([id, label], i) => {
      const cur = id === this.tab, done = !cur && seen.includes(id);
      return el('button', { role: 'tab', 'aria-selected': String(cur), title: `${i + 1}. ${label}${done ? ' (visited)' : ''}`, onclick: () => { this.show(id); this.onTabPicked(); } },
        icon(id as IconName, 18), el('span', { class: 'tab-label' }, label),
        el('span', { class: `step-badge${done ? ' done' : cur ? ' current' : ''}`, 'aria-hidden': 'true' }, done ? '✓' : String(i + 1)));
    }));
    this.renderFooter();
  }

  private renderFooter() {
    if (!this.footerEl) return;
    const i = TABS.findIndex(([id]) => id === this.tab), prev = TABS[i - 1], next = TABS[i + 1];
    this.footerEl.replaceChildren(
      el('div', { class: 'guide-meta' }, el('span', {}, `Step ${i + 1} of ${TABS.length} · ${TABS[i][1]}`),
        el('span', { class: 'guide-dots', 'aria-hidden': 'true' }, ...TABS.map((_, k) => el('span', { class: k === i ? 'cur' : k < i ? 'past' : '' })))),
      el('div', { class: 'guide-nav' },
        el('button', { class: 'guide-back', onclick: () => prev && this.show(prev[0]), style: prev ? '' : 'visibility:hidden' }, 'Back'),
        next ? el('button', { class: 'primary guide-next', onclick: () => this.show(next[0]) }, `Next: ${next[1]}`, icon('chevronRight', 16))
          : el('button', { class: 'guide-next', disabled: true }, 'Last step')),
    );
  }

  render() {
    const scroll = this.panelEl.scrollTop;
    const fn = { project: this.projectTab, board: this.boardTab, terrain: this.terrainTab, track: this.trackTab, scenery: this.sceneryTab, fit: this.fitTab, preview: this.previewTab, print: this.printTab, export: this.exportTab }[this.tab];
    this.panelEl.replaceChildren(...cards(fn.call(this).filter(Boolean) as Node[]));
    this.panelEl.scrollTop = scroll;
  }

  // ---------------- Project ----------------
  private projectTab(): Nodes {
    const app = this.app, p = app.project;
    return [
      h3('Project'),
      textRow('Name', p.name, (v) => app.edit(['project'], (q) => { q.name = v; })),
      selRow<Scale>('Scale', p.scale, [['N', 'N (1:160)'], ['HO', 'HO (1:87)']], async (v) => {
        if (v === p.scale) return;
        if (p.layout.pieces.length && !(await askConfirm('Changing scale starts a new layout: track pieces are specific to a scale, so the current track is removed.', { ok: `Switch to ${v}`, danger: true }))) { this.render(); return; }
        const d = defaultProject(v);
        app.edit(['project', 'layout', 'settings', 'board', 'terrain'], (q) => { q.scale = v; q.layout = { pieces: [] }; q.inventory = d.inventory; q.fit = defaultFit(app.cat); q.fit = d.fit; q.print.cell = d.print.cell; });
      }),
      el('div', { class: 'btns' },
        btn('New project', async () => { if (await askConfirm(`Start a new project? This replaces "${p.name}"; save it (or save a version) first if you want to keep it.`, { ok: 'New project', danger: true })) app.replaceProject(defaultProject(p.scale), new Map()); }),
        btn('Open .landscape…', async () => {
          const f = await pickFile('.landscape,.zip'); if (!f) return;
          try { app.openFile(new Uint8Array(await f.arrayBuffer())); app.setStatus(`Opened ${f.name}`); } catch (e) { void showMessage((e as Error).message, 'Could not open the file'); }
        }),
        btn('Save .landscape', () => download(`${p.name.replace(/[^\w.-]+/g, '_')}.landscape`, app.saveFile()), 'primary'),
      ),
      hint('A .landscape file is a zip holding the settings, layout, imported models, heightmap and saved versions. Your work is also autosaved in this browser.'),
      ...this.demosCard(),
      ...this.versionsCard(),
      h3('Keyboard'),
      el('div', { class: 'muted' }, 'R rotate · Shift+R rotate back · F flip / swap hand · Delete remove · Ctrl+Z undo · Ctrl+Y redo · Esc stop placing. Middle- or right-drag pans, scroll zooms.'),
    ];
  }

  /** Demo layouts: finished projects to explore (each replaces the current project). */
  private demosCard(): Nodes {
    const app = this.app, p = app.project;
    const open = (d: typeof DEMOS[number]) => {
      app.replaceProject(d.make(), new Map());
      app.setStatus(`Opened the ${d.name} demo. The fit preview shows the terrain, tunnels and bridges; Build tiles on the Finalize tab to see the printed parts.`);
      this.show('fit');
    };
    // Nothing to lose: open straight away; otherwise ask (in the page: see dialogs.ts)
    const empty = !p.layout.pieces.length && !p.areas.length && !p.models.placed.length && !p.tunnels.length && !(p.bridges ?? []).length;
    const pick = async (d: typeof DEMOS[number]) => {
      if (empty || await askConfirm(`Open the "${d.name}" demo? It replaces "${p.name}"; save it (or save a version) first if you want to keep it.`, { ok: 'Open demo' })) open(d);
    };
    return [
      h3('Demo layouts'),
      hint('Finished example projects: board, terrain, track, scenery, tunnels and bridges. Open one to see what the app makes, then change anything.'),
      el('div', { class: 'list' }, ...DEMOS.map((d) => el('div', { class: 'item', onclick: () => pick(d) },
        el('strong', {}, d.name), el('span', { class: 'tag' }, d.scale), el('div', { class: 'muted' }, d.blurb)))),
    ];
  }

  /** Saved versions: save, compare with the current work, restore (undoable) or delete. */
  private versionsCard(): Nodes {
    const app = this.app;
    const name = el('input', { type: 'text', placeholder: `Version ${app.snapshots.length + 1}`, 'aria-label': 'Version name' }) as HTMLInputElement;
    const save = () => { const s = app.saveSnapshot(name.value); app.setStatus(`Saved version "${s.name}"`); };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const list = [...app.snapshots].reverse().map((s) => {
      let diff: Node | null = null;
      if (this.compareId === s.id) {
        const lines = compareProjects(migrate(JSON.parse(s.project)), app.project);
        diff = lines.length ? el('ul', { class: 'diff' }, ...lines.map((l) => el('li', {}, l))) : el('div', { class: 'muted' }, 'Same as your current work.');
      }
      return el('div', { class: 'item' },
        el('div', {}, el('strong', {}, s.name), s.auto ? el('span', { class: 'tag' }, 'auto') : null),
        el('div', { class: 'muted' }, `${fmt(s.createdAt)} · app v${s.appVersion}`),
        diff ? el('div', { class: 'muted' }, 'Changes since this version:') : null, diff,
        el('div', { class: 'btns' },
          btn('Restore', async () => { if (await askConfirm(`Restore "${s.name}"? Your current work is saved as a version first, and Undo brings it back.`, { ok: 'Restore' })) { app.restoreSnapshot(s.id); app.setStatus(`Restored "${s.name}"`); } }),
          btn(this.compareId === s.id ? 'Hide changes' : 'Compare', () => { this.compareId = this.compareId === s.id ? null : s.id; this.render(); }),
          btn('Rename', async () => { const n = await askText('Version name', s.name, { ok: 'Rename' }); if (n?.trim()) app.renameSnapshot(s.id, n.trim()); }),
          btn('Delete', async () => { if (await askConfirm(`Delete the saved version "${s.name}"? This can't be undone.`, { ok: 'Delete', danger: true })) app.deleteSnapshot(s.id); })));
    });
    return [
      h3('Versions'),
      el('div', { class: 'row' }, el('label', {}, 'Name'), name),
      el('div', { class: 'btns' }, btn('Save version', save, 'primary'), btn(`What's new in v${APP_VERSION}`, () => openChangelog())),
      hint('Save a version before a big change. Versions are stored in the project file and in autosave.'),
      app.snapshots.length ? el('div', { class: 'list versions' }, ...list) : el('div', { class: 'muted' }, 'No saved versions yet.'),
    ];
  }

  // ---------------- Board ----------------
  private boardTab(): Nodes {
    const app = this.app, p = app.project, b = p.board;
    const out: Nodes = [h3('Mounting board'), selRow('Board source', b.mode, [['parametric', 'Dimensions'], ['imported', 'Uploaded file']], (v) => app.edit(['board'], (q) => { q.board.mode = v; }))];
    if (b.mode === 'parametric') {
      out.push(
        numRow('Width (east-west)', b.spec.width, (v) => app.edit(['board'], (q) => { q.board.spec.width = v; }), { unit: 'mm', min: 100 }),
        numRow('Length (north-south)', b.spec.length, (v) => app.edit(['board'], (q) => { q.board.spec.length = v; }), { unit: 'mm', min: 100 }),
      );
      ['South-west', 'South-east', 'North-east', 'North-west'].forEach((name, i) => {
        const c = b.spec.corners[i] ?? { style: 'square' };
        const size = c.style === 'round' ? c.radius : c.style === 'chamfer' ? c.size : 0;
        const setCorner = (cs: CornerStyle) => app.edit(['board'], (q) => { q.board.spec.corners[i] = cs; for (let k = 0; k < 4; k++) q.board.spec.corners[k] ??= { style: 'square' }; });
        out.push(el('div', { class: 'row' }, el('label', {}, `${name} corner`),
          el('div', { style: 'display:grid;grid-template-columns:1fr 60px;gap:4px' },
            (() => { const s = el('select', {}, ...[['square', 'Square'], ['round', 'Rounded'], ['chamfer', 'Chamfer']].map(([v, l]) => el('option', { value: v, selected: v === c.style }, l))) as HTMLSelectElement; s.onchange = () => setCorner(s.value === 'round' ? { style: 'round', radius: size || 50 } : s.value === 'chamfer' ? { style: 'chamfer', size: size || 50 } : { style: 'square' }); return s; })(),
            (() => { const n = el('input', { type: 'number', value: String(size), disabled: c.style === 'square' }) as HTMLInputElement; n.onchange = () => { const v = parseFloat(n.value); setCorner(c.style === 'round' ? { style: 'round', radius: v } : { style: 'chamfer', size: v }); }; return n; })())));
      });
    } else {
      out.push(
        el('div', { class: 'btns' }, btn('Upload STL / 3MF / SVG / DXF…', () => this.importBoard(), 'primary')),
        hint('For a model, the app takes the outline of its highest large flat top surface (holes included), falling back to its silhouette. Small holes and pins on the board become fixing positions.'),
      );
      if (this.pendingBoard) {
        const pb = this.pendingBoard;
        const bb = pb.rings[0].reduce((a, q) => ({ x: Math.max(a.x, q[0]), y: Math.max(a.y, q[1]) }), { x: 0, y: 0 });
        out.push(el('div', { class: 'item selected' }, `${pb.name}: ${bb.x.toFixed(0)} × ${bb.y.toFixed(0)} mm, ${pb.rings.length - 1} cut-out(s), ${pb.holes.filter((h) => h.kind !== 'pin').length} hole(s), ${pb.holes.filter((h) => h.kind === 'pin').length} pin(s)`),
          el('div', { class: 'btns' }, btn('Use this outline', () => { app.edit(['board'], (q) => { q.board.imported = pb; q.board.mode = 'imported'; }); this.pendingBoard = null; }, 'primary'), btn('Discard', () => { this.pendingBoard = null; app.changed(['board']); })));
      } else if (b.imported) out.push(el('div', { class: 'muted' }, `Using ${b.imported.name} (${b.imported.holes.length} holes/pins detected)`));
    }
    out.push(
      h3('Margins'),
      numRow('Shrink outline by', b.shrink, (v) => app.edit(['board'], (q) => { q.board.shrink = Math.max(0, v); }), { unit: 'mm', hint: 'Optional edge margin: the landscape stops this far inside the board edge.' }),
      numRow('Track distance from edge', b.trackMargin, (v) => app.edit(['settings'], (q) => { q.board.trackMargin = v; }), { unit: 'mm' }),
    );
    const { w, l } = app.boardSize();
    out.push(el('div', { class: 'muted' }, `Landscape outline: ${w.toFixed(0)} × ${l.toFixed(0)} mm`));
    return out;
  }

  private async importBoard() {
    const f = await pickFile('.stl,.3mf,.svg,.dxf'); if (!f) return;
    const app = this.app;
    try {
      const n = f.name.toLowerCase();
      let board;
      if (n.endsWith('.svg')) board = boardFromSVG(await f.text());
      else if (n.endsWith('.dxf')) board = boardFromDXF(await f.text());
      else {
        const r = boardFromMesh(app.wasm!, readMeshFile(f.name, await f.arrayBuffer()));
        board = r.board;
        app.setStatus(r.method === 'top-surface' ? `Found the top surface at z = ${r.topZ.toFixed(1)} mm` : 'No large flat top found; used the silhouette');
      }
      this.pendingBoard = { ...board, name: f.name };
      // preview the outline in the editor
      const keep = app.project.board.imported;
      app.project.board.imported = this.pendingBoard;
      app.project.board.mode = 'imported';
      app.changed(['board']);
      app.project.board.imported = keep ?? this.pendingBoard;
    } catch (e) { void showMessage((e as Error).message, 'Could not read the board'); }
  }

  // ---------------- Terrain ----------------
  private terrainTab(): Nodes {
    const app = this.app, t = app.project.terrain;
    const set = (fn: (q: typeof t) => void) => app.edit(['terrain'], (q) => fn(q.terrain));
    const out: Nodes = [h3('Terrain'), selRow('Source', t.source, [['generated', 'Generated'], ['heightmap', 'Heightmap / elevation file'], ['flat', 'Flat']], (v) => set((q) => { q.source = v; }))];
    if (t.source === 'flat') out.push(numRow('Ground height', t.flatHeight, (v) => set((q) => { q.flatHeight = v; }), { unit: 'mm' }));
    if (t.source === 'generated') {
      const n = t.noise;
      out.push(
        el('div', { class: 'row' }, el('label', {}, 'Seed'), el('div', { style: 'display:grid;grid-template-columns:1fr auto;gap:4px' },
          (() => { const i = el('input', { type: 'number', value: String(n.seed) }) as HTMLInputElement; i.onchange = () => set((q) => { q.noise.seed = parseInt(i.value, 10) || 0; }); return i; })(),
          btn('🎲', () => set((q) => { q.noise.seed = Math.floor(Math.random() * 1e6); }), '', 'Random seed'))),
        numRow('Lowest ground', n.baseHeight, (v) => set((q) => { q.noise.baseHeight = v; }), { unit: 'mm' }),
        numRow('Max height above that', n.maxHeight, (v) => set((q) => { q.noise.maxHeight = v; }), { unit: 'mm' }),
        numRow('Feature size', n.scale, (v) => set((q) => { q.noise.scale = Math.max(20, v); }), { unit: 'mm' }),
        sliderRow('Roughness', n.roughness, 0.2, 0.8, 0.05, (v) => set((q) => { q.noise.roughness = v; })),
        sliderRow('Ridges', n.ridge, 0, 1, 0.05, (v) => set((q) => { q.noise.ridge = v; })),
        sliderRow('Mountain mask', n.mountainMask, 0, 1, 0.05, (v) => set((q) => { q.noise.mountainMask = v; })),
        sliderRow('Octaves', n.octaves, 1, 8, 1, (v) => set((q) => { q.noise.octaves = v; })),
        h3('Desert'),
        el('div', { class: 'btns' },
          btn('Desert preset', () => set((q) => { q.noise = { ...desertNoise(q.noise.seed) }; q.palette = 'desert'; }), '', 'Broad flat basins, stepped rock slopes and dry washes, in desert colours (like northern Arizona). Add plateaus, mesas and buttes on the Scenery tab.'),
          btn('Rolling hills preset', () => set((q) => { q.noise = { ...defaultNoise, seed: q.noise.seed }; q.palette = undefined; }))),
        sliderRow('Basin floors', n.basin ?? 0, 0, 1, 0.05, (v) => set((q) => { q.noise.basin = v || undefined; })),
        hint('Presses the low ground flat into broad basin floors, leaving the high ground standing.'),
        numRow('Rock terraces', n.terrace ?? 0, (v) => set((q) => { q.noise.terrace = v > 0 ? Math.min(40, v) : undefined; }), { unit: 'mm', hint: 'Slopes erode into steps along the rock strata, this tall. 0 for none.' }),
        (n.terrace ?? 0) > 0 ? sliderRow('Terrace sharpness', n.terraceSharp ?? 0.6, 0, 1, 0.05, (v) => set((q) => { q.noise.terraceSharp = v; })) : null,
        sliderRow('Dry washes', n.washes ?? 0, 0, 1, 0.05, (v) => set((q) => { q.noise.washes = v || undefined; })),
        hint('Narrow, flat-bottomed dry stream beds (arroyos) winding across the low ground.'),
      );
    }
    out.push(selRow<'temperate' | 'desert'>('Colours', t.palette ?? 'temperate', [['temperate', 'Green country'], ['desert', 'Desert sand and red rock']], (v) => set((q) => { q.palette = v === 'temperate' ? undefined : v; }), 'How the terrain is coloured in the plan and the 3D view (the print is one colour).'));
    if (t.source === 'heightmap') {
      out.push(el('div', { class: 'btns' }, btn('Load PNG / GeoTIFF…', () => this.importHeightmap(), 'primary')),
        hint('Hand-made: 8- or 16-bit greyscale PNG (white = high). Real-world: a GeoTIFF from SRTM, USGS 3DEP or similar, already cropped to the area.'));
      const hm = t.heightmap;
      if (hm) {
        out.push(el('div', { class: 'muted' }, `${hm.name}: ${hm.width} × ${hm.height} px${hm.geo ? `, elevation ${hm.geo.min.toFixed(0)}–${hm.geo.max.toFixed(0)} m` : ''}`),
          selRow<FitMode>('Fit to board', hm.fit, [['stretch', 'Stretch'], ['fit', 'Fit (keep aspect, pad)'], ['crop', 'Crop (keep aspect, fill)']], (v) => set((q) => { q.heightmap!.fit = v; })),
          numRow('Vertical scale (full range)', hm.vertical, (v) => set((q) => { q.heightmap!.vertical = v; }), { unit: 'mm', hint: hm.geo ? `True ${app.project.scale} scale would be ${((hm.geo.max - hm.geo.min) * 1000 / app.cat.ratio).toFixed(0)} mm; most layouts exaggerate or compress this.` : undefined }),
          numRow('Base / sea level', hm.base, (v) => set((q) => { q.heightmap!.base = v; }), { unit: 'mm' }));
      }
    }
    out.push(
      h3('Brushes'),
      el('div', { class: 'btns' }, ...(['raise', 'lower', 'smooth', 'flatten'] as const).map((k) => btn(k[0].toUpperCase() + k.slice(1), () => { this.ed.brush.kind = k; this.ed.setTool('brush'); this.render(); }, this.ed.tool === 'brush' && this.ed.brush.kind === k ? 'active' : ''))),
      sliderRow('Radius (mm)', this.ed.brush.radius, 5, 200, 5, (v) => { this.ed.brush.radius = v; }),
      sliderRow('Strength', this.ed.brush.strength, 0.1, 5, 0.1, (v) => { this.ed.brush.strength = v; }),
      el('div', { class: 'btns' }, btn('Stop brushing', () => { this.ed.setTool('select'); this.render(); }), btn('Clear brush edits', () => set((q) => { q.editsAsset = undefined; q.editsLattice = undefined; }))),
      hint('Paint in the 2D view. Edits are stored on top of the generated or imported terrain.'),
      h3('Resolution'),
      numRow('Mesh cell size', app.project.print.cell, (v) => app.edit(['terrain', 'settings'], (q) => { q.print.cell = Math.max(0.5, v); }), { unit: 'mm', hint: `Used when building tiles; smaller is smoother but slower. While editing, terrain is shown at ${app.previewCell} mm.` }),
    );
    return out;
  }

  private async importHeightmap() {
    const f = await pickFile('.png,.tif,.tiff'); if (!f) return;
    try {
      const img = await decodeHeightmapFile(f.name, await f.arrayBuffer());
      const id = uid('hm');
      this.app.assets.set(id, packFloats(img.data));
      const geo = 'minElevation' in img ? { min: (img as any).minElevation as number, max: (img as any).maxElevation as number } : undefined;
      const vertical = geo ? Math.min(120, Math.max(20, ((geo.max - geo.min) * 1000) / this.app.cat.ratio)) : 60;
      this.app.edit(['terrain'], (q) => { q.terrain.heightmap = { asset: id, name: f.name, width: img.width, height: img.height, fit: 'stretch', vertical, base: q.fit.formationHeight * 0.75, geo }; q.terrain.source = 'heightmap'; q.terrain.editsAsset = undefined; });
      this.app.setStatus(`Loaded ${f.name} (${img.bitDepth}-bit)`);
    } catch (e) { void showMessage((e as Error).message, 'Could not load the file'); }
  }

  // ---------------- Track ----------------
  /** Piece buttons, with the parts you own first. Unowned parts are easy to pick by mistake (e.g. R216 next to R249). */
  private palette(): Nodes {
    const cat = this.app.cat, inv = this.app.project.inventory;
    const button = (pn: string, owned: boolean) => {
      const part = cat.parts[pn], piece = part.contents[0].piece;
      const cls = [this.ed.armed === piece ? 'active' : '', owned ? '' : 'unowned'].filter(Boolean).join(' ');
      return el('button', { class: cls, onclick: () => { this.ed.arm(piece); this.render(); }, title: part.name },
        `${pn} ${piece}`, el('small', {}, `${part.name}${part.verified ? '' : ' · unverified'}${owned ? '' : ' · not owned'}`));
    };
    const all = Object.keys(cat.parts);
    const owned = all.filter((pn) => (inv[pn] ?? 0) > 0), other = all.filter((pn) => !((inv[pn] ?? 0) > 0));
    return [
      owned.length ? el('div', { class: 'palette-label' }, 'In your inventory') : null,
      owned.length ? el('div', { class: 'palette' }, ...owned.map((pn) => button(pn, true))) : null,
      el('details', { class: 'palette-other', open: owned.length === 0 },
        el('summary', {}, `Other parts (${other.length})`),
        el('div', { class: 'palette' }, ...other.map((pn) => button(pn, false)))),
    ];
  }

  private trackTab(): Nodes {
    const app = this.app, cat = app.cat, p = app.project;
    const chk = checkLayout(cat, p.layout, p.inventory, app.board.rings, p.board.trackMargin);
    const invText = Object.entries(p.inventory).map(([k, v]) => `${k} x${v}`).join('\n');
    const ta = el('textarea', {}, invText) as HTMLTextAreaElement;
    const invMsg = el('div', { class: 'muted' });
    ta.addEventListener('change', () => {
      const r = parseInventory(cat, ta.value);
      if (r.unknown.length) invMsg.textContent = `Not recognised: ${r.unknown.join(', ')}`;
      app.edit(['layout'], (q) => { q.inventory = r.inventory; });
    });
    const out: Nodes = [
      h3('Inventory'), ta, invMsg, hint('One part number per line with a quantity of packs, e.g. "20-000 x2".'),
      h3('Tools'),
      el('div', { class: 'btns' },
        btn('Select', () => this.ed.setTool('select'), this.ed.tool === 'select' ? 'active' : ''),
        btn('Measure', () => this.ed.setTool('measure'), this.ed.tool === 'measure' ? 'active' : ''),
        btn('Pin measurement', () => this.ed.pinMeasure()),
        btn('Undo', () => app.undo(), '', 'Ctrl+Z'), btn('Redo', () => app.redo(), '', 'Ctrl+Y'),
      ),
      h3('Place a piece'),
      ...this.palette(),
      hint('Click near an open end (orange arrow) to join it. R cycles which end joins, F flips a curve or swaps a turnout\'s hand.'),
    ];
    // selection
    const sel = app.selection?.kind === 'piece' ? p.layout.pieces.find((x) => x.id === (app.selection as any).id) : null;
    if (sel) {
      const def = cat.pieces[sel.piece];
      out.push(h3(`Selected: ${sel.piece}`),
        el('div', { class: 'btns' }, btn('Rotate (R)', () => this.ed.rotate()), btn(def.kind === 'turnout' ? 'Swap hand (F)' : 'Flip (F)', () => this.ed.flip()), btn('Delete', () => this.ed.deleteSelection())),
        chkRow('Pinned (kept by auto-fill)', !!sel.pinned, (v) => app.edit(['layout'], (q) => { q.layout.pieces.find((x) => x.id === sel.id)!.pinned = v; })),
        selRow<SectionMode>('Section', sel.section ?? 'auto', [['auto', 'Auto'], ['tunnel', 'Force tunnel'], ['cut', 'Force open cut'], ['bridge', 'Force bridge']], (v) => app.edit(['layout'], (q) => { q.layout.pieces.find((x) => x.id === sel.id)!.section = v; })),
        def.kind === 'turnout' ? el('div', { class: 'muted' }, `Motor on the ${(def as TurnoutDef).motorSide === 'L' ? 'left' : 'right'}; a wire hole is added under it.`) : null);
    }
    // checks
    const gapTxt = chk.gaps.map((g) => `${g.distance.toFixed(1)} mm / ${g.angle.toFixed(1)}°`).join(', ');
    out.push(h3('Checks'), el('ul', {},
      el('li', { class: chk.closed ? 'good' : 'warn' }, chk.closed ? 'Loop closes' : `${chk.openEnds.length} open end(s)${gapTxt ? `; nearest gaps ${gapTxt}` : ''}`),
      el('li', { class: chk.overlaps.length ? 'bad' : 'good' }, chk.overlaps.length ? `${chk.overlaps.length} overlap(s) (red)` : 'No overlaps'),
      el('li', { class: chk.outside.length ? 'bad' : 'good' }, chk.outside.length ? `${chk.outside.length} piece(s) outside the board or within ${p.board.trackMargin} mm of the edge` : 'Track inside the board margin'),
      el('li', { class: chk.inventory.exceeded ? 'bad' : 'good' }, chk.inventory.exceeded ? 'Uses more pieces than you own' : 'Within your inventory'),
    ));
    out.push(el('table', {}, el('tr', {}, el('th', {}, 'Piece'), el('th', { class: 'num' }, 'Used'), el('th', { class: 'num' }, 'Owned'), el('th', { class: 'num' }, 'Short')),
      ...chk.inventory.rows.filter((r) => r.used || r.owned).map((r) => el('tr', {}, el('td', {}, r.piece), el('td', { class: 'num' }, String(r.used)), el('td', { class: 'num' }, String(r.owned)), el('td', { class: `num ${r.short ? 'bad' : ''}` }, String(r.short))))));
    // auto layout
    out.push(h3('Auto layout'),
      selRow<Template>('Template', this.template, [['oval', 'Oval'], ['oval-siding', 'Oval with passing siding'], ['dogbone', 'Dogbone'], ['figure8', 'Figure-8 at grade (needs a 90° crossing)']], (v) => { this.template = v; }),
      el('div', { class: 'btns' },
        btn('Find loops', () => {
          app.setStatus('Searching…');
          setTimeout(() => {
            this.candidates = autoLoop(cat, this.template, p.inventory, app.board.rings, p.board.trackMargin);
            app.setStatus(`${this.candidates.length} candidate(s)`);
            this.render();
          }, 10);
        }, 'primary'),
        btn('Fill gaps (hybrid)', () => {
          const r = hybridFill(cat, p.layout, p.inventory);
          app.edit(['layout'], (q) => { q.layout = { pieces: r.layout.pieces.map((x) => ({ ...x })) }; });
          app.setStatus(`Filled ${r.filled} gap(s)${r.unfilled ? `, ${r.unfilled} could not be filled from your inventory` : ''}`);
        }),
        btn('Clear layout', async () => { if (await askConfirm('Remove all the track? Undo brings it back.', { ok: 'Remove all track', danger: true })) app.edit(['layout'], (q) => { q.layout = { pieces: [] }; }); }),
      ),
      hint('Loops use only pieces you own and must fit inside the board margin. Hybrid keeps pinned pieces and fills between open ends.'));
    if (this.candidates.length) out.push(el('div', { class: 'list' }, ...this.candidates.map((c) => el('div', { class: 'item', onclick: () => app.edit(['layout'], (q) => { q.layout = { pieces: c.layout.pieces.map((x) => ({ ...x, pinned: false })) }; }) },
      el('strong', {}, c.description), el('div', { class: 'muted' }, `${c.layout.pieces.length} pieces · fills ${c.score.toFixed(0)} · closure ${c.closureError.toFixed(2)} mm · click to use`)))));
    return out;
  }

  // ---------------- Scenery ----------------
  private sceneryTab(): Nodes {
    return sceneryTab({
      app: this.app, ed: this.ed, render: () => this.render(),
      placeBox: (name: string, size: Vec3, pos: Vec2, rot: number, kind: AreaKind) => this.addModel({ shape: 'box', name, size, pos, rot, kind }),
      importModel: () => this.importModel(),
      modelForm: (m: PlacedModel) => this.modelForm(m),
    });
  }

  // ---------------- Preview ----------------
  private previewTab(): Nodes {
    const sim = this.v3.sim;
    if (!sim) return [el('div', { class: 'muted' }, 'Preview is not available.')];
    return previewTab({ app: this.app, sim, render: () => this.render(), goTo: (t) => this.show(t) });
  }

  // ---------------- Fit ----------------
  private fitTab(): Nodes {
    const app = this.app, f = app.project.fit, lids = app.project.lids;
    const set = (fn: (q: typeof f) => void) => app.edit(['settings'], (q) => fn(q.fit));
    const lv = levelsFor(app.cat, f);
    const out: Nodes = [
      h3('Track bed'),
      numRow('Ground level at the track', f.formationHeight, (v) => set((q) => { q.formationHeight = v; }), { unit: 'mm' }),
      numRow('Roadbed seat depth', f.seatDepth, (v) => set((q) => { q.seatDepth = v; }), { unit: 'mm' }),
      numRow('Seat fit tolerance (each side)', f.seatTolerance, (v) => set((q) => { q.seatTolerance = v; }), { unit: 'mm' }),
      numRow('Shoulder', f.shoulder, (v) => set((q) => { q.shoulder = v; }), { unit: 'mm' }),
      numRow('Bank angle', f.bankAngle, (v) => set((q) => { q.bankAngle = Math.min(80, Math.max(10, v)); }), { unit: '°' }),
      numRow('Bank smoothing', f.bankBlend ?? defaultBankBlend(app.cat), (v) => set((q) => { q.bankBlend = Math.min(200, Math.max(0, v)); }), { unit: 'mm', hint: 'Rounds the foot of each bank into the shoulder and its top into the natural ground, so track beside a hill or mountain sits in a soft valley instead of a sharp notch. 0 gives hard edges.' }),
      numRow('Steepest track grade', f.maxGrade ?? 0, (v) => set((q) => { q.maxGrade = Math.round(Math.min(MAX_GRADE_LIMIT, Math.max(0, v)) * 10) / 10; }), { unit: '%', min: 0, max: MAX_GRADE_LIMIT, step: 0.1, hint: `The track rises and falls with the ground, never steeper than this (0–${MAX_GRADE_LIMIT} %), so cuts and embankments are shallower. Each piece is a straight ramp, the grade changes by at most ${(MAX_JOINT_BREAK * 100).toFixed(0)} % at a rail joint, and turnouts and crossings sit level. Ground high enough for a tunnel keeps its tunnel. 0 keeps the whole track at the ground level above.` }),
      this.gradeSummary(),
      el('div', { class: 'muted' }, `Rail top ${lv.railTop.toFixed(1)} mm${app.rise.max > 0.05 ? `–${(lv.railTop + app.rise.max).toFixed(1)} mm` : ''} · bore ${(2 * lv.boreHalfWidth).toFixed(0)} mm wide, apex ${lv.boreTop.toFixed(1)} mm above the board${app.rise.max > 0.05 ? ' where the track is lowest' : ''}`),
      h3('Tunnels'),
      el('div', { class: 'btns' }, btn('Add tunnel…', () => this.ed.setTool('tunnel'), this.ed.tool === 'tunnel' ? 'active primary' : 'primary')),
      hint(`Click on the track in the 2D view to drop a tunnel. Track inside it always becomes tunnel, and the terrain is raised to at least ${(lv.boreTop + f.roofMin + 2).toFixed(0)} mm there so there's a mountain to bore through. Drag to move, R to turn, Delete to remove.`),
      ...this.tunnelList(),
      numRow('Mountain slope', f.mountainSlope ?? 45, (v) => set((q) => { q.mountainSlope = Math.min(75, Math.max(15, v)); }), { unit: '°', hint: 'How steeply a raised tunnel mountain falls away. Also used for pieces set to "Force tunnel".' }),
      numRow('Minimum roof over the bore', f.roofMin, (v) => set((q) => { q.roofMin = v; }), { unit: 'mm' }),
      numRow('Clearance margin', f.clearanceMargin, (v) => set((q) => { q.clearanceMargin = v; }), { unit: 'mm' }),
      numRow('Shortest tunnel', f.minTunnel, (v) => set((q) => { q.minTunnel = v; }), { unit: 'mm', hint: 'Shorter tunnels become cuts.' }),
      numRow('Shortest cut between tunnels', f.minCut, (v) => set((q) => { q.minCut = v; }), { unit: 'mm', hint: 'Shorter gaps join the tunnels.' }),
      ...this.bridgeCard(),
      h3('Tunnel lids'),
      selRow('Tunnel lid', lids.mode, [['removable', 'Removable (lift-off lid)'], ['solid', 'One solid piece']], (v) => app.edit(['settings'], (q) => { q.lids.mode = v; })),
    ];
    if (lids.mode === 'removable') out.push(
      numRow('Lid overlap beyond bore', lids.margin, (v) => app.edit(['settings'], (q) => { q.lids.margin = v; }), { unit: 'mm' }),
      numRow('Register pin diameter', lids.pinDiameter, (v) => app.edit(['settings'], (q) => { q.lids.pinDiameter = v; }), { unit: 'mm' }),
      chkRow('Finger notch', lids.notch, (v) => app.edit(['settings'], (q) => { q.lids.notch = v; })),
    );
    out.push(chkRow('Export portal faces', app.project.print.portals, (v) => app.edit(['settings'], (q) => { q.print.portals = v; })));
    out.push(el('div', { class: 'btns' }, btn(app.previewState.running ? 'Updating…' : 'Refresh preview', () => app.runPreview(), 'primary')),
      chkRow('Update the preview automatically', app.autoPreview, (v) => { app.autoPreview = v; if (v) app.schedulePreview(0); this.render(); }),
      hint(`The preview flattens the track bed, decides tunnels vs cuts and lays out the tiles, at ${app.previewCell} mm resolution. Tunnels show brown in the 2D view.`),
      app.previewState.error ? el('div', { class: 'bad' }, app.previewState.error) : null);
    if (app.preview) {
      const runs = app.preview.fit.runs, brs = app.preview.fit.bridges ?? [];
      out.push(el('div', { class: 'muted' }, `${runs.length} tunnel(s)${runs.length ? `: ${runs.map((r) => `${r.length.toFixed(0)} mm`).join(', ')}` : ''} · ${brs.length} bridge(s)${brs.length ? `: ${brs.map((b) => `${b.style ?? 'girder'} ${b.length.toFixed(0)} mm${b.water ? ' over water' : ''}${b.piers.length ? ` on ${b.piers.length} pier(s)` : ''}`).join(', ')}` : ''} · ${app.preview.tiling.tiles.length} tiles`));
    }
    out.push(this.progressEl());
    return out;
  }

  /** How the track climbs, from the current grade profile. */
  private gradeSummary(): Node | null {
    const app = this.app, r = app.rise;
    if (!(app.project.fit.maxGrade ?? 0) || !app.project.layout.pieces.length) return null;
    if (r.max <= 0.05) return el('div', { class: 'muted' }, 'The track stays at the ground level above (the ground under it is no higher).');
    const steep = steepestTrackGrade(r, worldPiecesOf(app.cat, app.project.layout));
    return el('div', { class: 'muted' }, `The track climbs up to ${r.max.toFixed(1)} mm above that level; steepest ${(steep * 100).toFixed(1)} %.`);
  }

  private tunnelList(): Nodes {
    const app = this.app, ts = app.project.tunnels;
    if (!ts.length) return [el('div', { class: 'muted' }, 'No tunnel objects yet. Tunnels also form on their own where natural ground over the track is high enough.')];
    const out: Nodes = [el('div', { class: 'list' }, ...ts.map((t, i) => el('div', { class: `item ${app.selection?.kind === 'tunnel' && app.selection.id === t.id ? 'selected' : ''}`, onclick: () => app.select({ kind: 'tunnel', id: t.id }) },
      `Tunnel ${i + 1}: ${t.length.toFixed(0)} × ${t.width.toFixed(0)} mm`)))];
    const t = app.selection?.kind === 'tunnel' ? ts.find((x) => x.id === (app.selection as any).id) : undefined;
    if (t) {
      const set = (fn: (q: TunnelObject) => void) => app.edit(['settings'], (p) => { const x = p.tunnels.find((y) => y.id === t.id); if (x) fn(x); });
      out.push(
        numRow('Length (along the track)', t.length, (v) => set((q) => { q.length = Math.max(20, v); }), { unit: 'mm' }),
        numRow('Width', t.width, (v) => set((q) => { q.width = Math.max(20, v); }), { unit: 'mm', hint: 'Track inside the outline is tunnel; the mountain slopes away beyond it.' }),
        numRow('Rotation', t.rot, (v) => set((q) => { q.rot = v; }), { unit: '°' }),
        el('div', { class: 'btns' }, btn('Delete tunnel', () => { app.edit(['settings'], (p) => { p.tunnels = p.tunnels.filter((x) => x.id !== t.id); }); app.select(null); })),
      );
    }
    return out;
  }

  /** Bridges: placed bridge objects and the deck settings. */
  private bridgeCard(): Nodes {
    const app = this.app, f = app.project.fit, bs = bridgeSettings(app.cat, f), lv = levelsFor(app.cat, f);
    const set = (fn: (q: typeof f) => void) => app.edit(['settings'], (q) => fn(q.fit));
    const list = app.project.bridges ?? [];
    const out: Nodes = [
      h3('Bridges'),
      el('div', { class: 'btns' }, btn('Add bridge…', () => this.ed.setTool('bridge'), this.ed.tool === 'bridge' ? 'active primary' : 'primary')),
      hint('Track, roads and hiking paths over a river or lake become bridges by themselves. Add a bridge to carry the track, a road or a path over dry ground (a gully or a valley): click on it, and the ground under the deck is cut away below it. A road or path runs straight across its bridge, and its deck spans level from end to end. Drag to move, R to turn, Delete to remove. A piece can also be set to "Force bridge" on the Track tab.'),
    ];
    if (!list.length) out.push(el('div', { class: 'muted' }, 'No bridge objects yet.'));
    else out.push(el('div', { class: 'list' }, ...list.map((b, i) => el('div', { class: `item ${app.selection?.kind === 'bridge' && app.selection.id === b.id ? 'selected' : ''}`, onclick: () => app.select({ kind: 'bridge', id: b.id }) },
      `Bridge ${i + 1}${b.road ? ` (${app.project.areas.find((a) => a.id === b.road)?.name ?? 'road removed'})` : ''}: ${b.length.toFixed(0)} × ${b.width.toFixed(0)} mm`))));
    const b = app.selection?.kind === 'bridge' ? list.find((x) => x.id === (app.selection as { id: string }).id) : undefined;
    if (b) {
      const setB = (fn: (q: BridgeObject) => void) => app.edit(['settings'], (p) => { const x = p.bridges.find((y) => y.id === b.id); if (x) fn(x); });
      out.push(
        numRow(b.road ? 'Length (along the road)' : 'Length (along the track)', b.length, (v) => setB((q) => { q.length = Math.max(20, v); }), { unit: 'mm' }),
        numRow('Width', b.width, (v) => setB((q) => { q.width = Math.max(b.road ? 4 : 2 * lv.deckHalfWidth, v); }), { unit: 'mm', hint: b.road ? 'The road or path inside the rectangle is carried on the deck.' : 'Track inside the rectangle is carried on the deck.' }),
        selRow<string>('Carries', b.road ?? 'track', [['track', 'The track'], ...app.project.areas.filter((a) => isRoad(a)).map((a) => [a.id, a.name] as [string, string])], (v) => setB((q) => { q.road = v === 'track' ? undefined : v; }), 'What the bridge carries: the track, or a road or hiking path.'),
        numRow('Rotation', b.rot, (v) => setB((q) => { q.rot = v; }), { unit: '°' }),
        selRow<BridgeStyle | 'default'>('Style', b.style ?? 'default', [['default', `Default (${BRIDGE_STYLES.find(([k]) => k === bridgeStyleOf(f))![1]})`], ...BRIDGE_STYLES], (v) => setB((q) => { q.style = v === 'default' ? undefined : v; }), 'Also styles a bridge over water that this one covers.'),
        el('div', { class: 'btns' }, btn('Delete bridge', () => { app.edit(['settings'], (p) => { p.bridges = p.bridges.filter((x) => x.id !== b.id); }); app.select(null); })),
      );
    }
    out.push(
      selRow<BridgeStyle>('Bridge style', bridgeStyleOf(f), BRIDGE_STYLES, (v) => set((q) => { q.bridgeStyle = v; }), 'How bridges are built unless they set their own: Girder (plate girders under the deck), Truss (truss sides over the track), Trestle (timber bents) or Viaduct (masonry arches). To give a bridge over water its own style, drop a bridge on it and pick one. Roads set theirs on the Scenery tab.'),
      numRow('Deck thickness', bs.deck, (v) => set((q) => { q.bridgeDeck = Math.min(20, Math.max(1.5, v)); }), { unit: 'mm', hint: 'The printed deck the roadbed sits on. It rests in a pocket in the ground at each end.' }),
      numRow('Clearance under the deck', bs.clearance, (v) => set((q) => { q.bridgeClearance = Math.min(80, Math.max(0, v)); }), { unit: 'mm', hint: 'Water and ground under a bridge stay at least this far below the deck.' }),
      numRow('Longest span', bs.span, (v) => set((q) => { q.bridgeSpan = Math.max(40, v); }), { unit: 'mm', hint: 'Longer bridges stand on piers, printed with the tiles; the deck splits over each pier.' }),
      el('div', { class: 'muted' }, `Deck ${(2 * lv.deckHalfWidth).toFixed(0)} mm wide, underside ${lv.deckBottom.toFixed(1)} mm above the board; water under it at most ${underDeckFor(app.cat, f, lv, bridgeStyleOf(f)).toFixed(1)} mm${bridgeStyleOf(f) === 'girder' ? ` (the girders reach ${bs.girderDepth} mm below the deck)` : ''}. On a grade these heights rise with the track.`),
    );
    if (underDeckFor(app.cat, f, lv, bridgeStyleOf(f)) < app.project.print.minFloor + 1) out.push(el('div', { class: 'warn' }, 'There is almost no room under the deck: raise "Ground level at the track", or make the deck thinner or the clearance smaller.'));
    return out;
  }

  private progressEl(): Node {
    const b = this.app.buildState;
    return el('div', {}, el('div', { class: 'progress' }, el('div', { style: `width:${(b.frac * 100).toFixed(0)}%` })),
      el('div', { class: b.error ? 'bad' : 'muted' }, b.error ?? b.msg),
      b.running ? btn('Cancel', () => this.app.cancelBuild()) : null);
  }

  // ---------------- Models (listed in the Scenery tab) ----------------
  private addModel(o: { shape?: ModelShape; asset?: string; name: string; size?: Vec3; pos?: Vec2; rot?: number; kind?: AreaKind }) {
    const app = this.app;
    const { w, l } = app.boardSize();
    const m: PlacedModel = {
      id: uid('mdl'), name: o.name, asset: o.asset, shape: o.shape, size: o.size ?? [40, 30, 20], pos: [o.pos?.[0] ?? w / 2, o.pos?.[1] ?? l / 2, 0], rot: [0, 0, o.rot ?? 0], scale: [1, 1, 1],
      mode: 'add', extendBase: true, sink: 0, separate: false, clearance: null, depthLimit: app.project.print.minFloor, protectTrack: true, hullFallback: false,
      kind: o.kind ?? 'other',
    };
    m.pos[2] = this.groundUnder(m);
    app.edit(['models'], (q) => q.models.placed.push(m));
    app.select({ kind: 'model', id: m.id });
  }

  private groundUnder(m: PlacedModel): number {
    const g = this.app.preview?.fittedGrid ?? this.app.terrain;
    const lb = localBounds(this.app, m);
    const lift = lb ? -lb.min[2] * m.scale[2] : 0;
    return sample(g, m.pos[0], m.pos[1]) + lift;
  }

  private async importModel() {
    const f = await pickFile('.stl,.3mf,.obj'); if (!f) return;
    const app = this.app;
    try {
      const tm = readMeshFile(f.name, await f.arrayBuffer());
      let repaired: string | undefined;
      try { const r = manifoldFromTriMesh(app.wasm!, tm, false); repaired = r.message; r.manifold.delete(); }
      catch { repaired = 'not watertight: enable the convex-hull fallback or repair it'; }
      const asset = uid('mesh');
      app.assets.set(asset, packMesh(tm));
      app.edit(['models'], (q) => q.models.library.push({ id: uid('lib'), name: f.name.replace(/\.[^.]+$/, ''), asset, tris: tm.indices.length / 3, repaired }));
      this.addModel({ asset, name: f.name.replace(/\.[^.]+$/, '') });
    } catch (e) { void showMessage((e as Error).message, 'Could not load the file'); }
  }

  private modelForm(m: PlacedModel): Nodes {
    const app = this.app;
    const set = (fn: (q: PlacedModel) => void) => app.edit(['models'], (p) => { const x = p.models.placed.find((y) => y.id === m.id); if (x) fn(x); });
    const vec = (label: string, v: Vec3, apply: (q: PlacedModel, i: number, val: number) => void, unit: string) =>
      el('div', { class: 'row' }, el('label', {}, `${label} (${unit})`), el('div', { style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:3px' },
        ...v.map((val, i) => { const n = el('input', { type: 'number', value: String(+val.toFixed(2)), step: 'any', title: 'xyz'[i] }) as HTMLInputElement; n.onchange = () => set((q) => apply(q, i, parseFloat(n.value))); return n; })));
    const kinds = (Object.keys(AREA_KINDS) as AreaKind[]).filter((k) => AREA_KINDS[k].shape === 'polygon');
    const out: Nodes = [h3(`Selected model: ${m.name}`),
      textRow('Name', m.name, (v) => set((q) => { q.name = v; })),
      selRow<AreaKind>('Kind', m.kind ?? 'other', kinds.map((k) => [k, AREA_KINDS[k].label]), (v) => set((q) => { q.kind = v; q.flatten = AREA_KINDS[v].flatten || undefined; })),
      chkRow('Level the ground under it', !!m.flatten, (v) => set((q) => { q.flatten = v || undefined; }), 'Flattens the terrain under its footprint to the height of its base, easing into the ground around it.'),
      selRow('Mode', m.mode, [['add', 'Additive (joined to terrain)'], ['sub', 'Subtractive (cut out)']], (v) => set((q) => { q.mode = v; })),
      vec('Position', m.pos, (q, i, v) => { q.pos[i] = v; }, 'mm'),
      vec('Rotation', m.rot, (q, i, v) => { q.rot[i] = v; }, '°'),
      vec('Scale', m.scale, (q, i, v) => { q.scale[i] = v; }, '×'),
    ];
    if (m.shape) out.push(vec('Size', m.size, (q, i, v) => { q.size[i] = Math.max(0.5, v); }, 'mm'));
    out.push(h3('Snap'),
      el('div', { class: 'btns' },
        btn('Drop to ground', () => set((q) => { q.pos[2] = this.groundUnder(q); })),
        btn('Tilt to slope', () => set((q) => {
          const g = app.preview?.fittedGrid ?? app.terrain, e = 10;
          const dx = (sample(g, q.pos[0] + e, q.pos[1]) - sample(g, q.pos[0] - e, q.pos[1])) / (2 * e);
          const dy = (sample(g, q.pos[0], q.pos[1] + e) - sample(g, q.pos[0], q.pos[1] - e)) / (2 * e);
          q.rot[0] = (Math.atan(dy) * 180) / Math.PI; q.rot[1] = (-Math.atan(dx) * 180) / Math.PI;
        })),
        btn('Beside track', () => this.snapToTrack(m)),
        btn('To board edge', () => this.snapToEdge(m)),
        btn('Stack on nearest model', () => this.stackOnModel(m)),
      ),
      numRow('Track offset (centre to centre)', this.trackOffset, (v) => { this.trackOffset = v; }, { unit: 'mm' }),
      h3('Options'));
    if (m.mode === 'add') out.push(
      chkRow('Extend base to ground', m.extendBase, (v) => set((q) => { q.extendBase = v; })),
      numRow('Sink depth', m.sink, (v) => set((q) => { q.sink = v; }), { unit: 'mm' }),
      chkRow('Print as separate part', m.separate, (v) => set((q) => { q.separate = v; }), 'Exported on its own, with a matching pocket in the terrain.'),
    );
    if (m.mode === 'sub' || m.separate) out.push(
      numRow('Fit clearance', m.clearance ?? app.project.print.tolerance, (v) => set((q) => { q.clearance = v; }), { unit: 'mm' }),
    );
    if (m.mode === 'sub') out.push(numRow('Stop cut above tile floor', m.depthLimit, (v) => set((q) => { q.depthLimit = v; }), { unit: 'mm' }));
    out.push(
      chkRow('Protect the track', m.protectTrack, (v) => set((q) => { q.protectTrack = v; }), 'When on, the model can never block the track or the train clearance.'),
      m.asset ? chkRow('Use convex hull if not watertight', m.hullFallback, (v) => set((q) => { q.hullFallback = v; })) : null,
      el('div', { class: 'btns' }, btn('Duplicate', () => { const c = { ...structuredClone(m), id: uid('mdl'), pos: [m.pos[0] + 20, m.pos[1] + 20, m.pos[2]] as Vec3 }; app.edit(['models'], (q) => q.models.placed.push(c)); app.select({ kind: 'model', id: c.id }); }),
        btn('Delete', () => { app.edit(['models'], (q) => { q.models.placed = q.models.placed.filter((x) => x.id !== m.id); pruneLibrary(q); }); app.select(null); })),
    );
    return out;
  }

  private snapToTrack(m: PlacedModel) {
    const app = this.app, cat = app.cat;
    let best: { x: number; y: number; h: number } | null = null, bd = Infinity;
    for (const wp of worldPieces(cat, app.project.layout)) for (const s of wp.paths) for (const q of sampleSeg(s, 2)) {
      const d = Math.hypot(q.x - m.pos[0], q.y - m.pos[1]); if (d < bd) { bd = d; best = q; }
    }
    if (!best) { void showMessage('Place some track first.', 'No track yet'); return; }
    const nx = -Math.sin((best.h * Math.PI) / 180), ny = Math.cos((best.h * Math.PI) / 180);
    const side = Math.sign((m.pos[0] - best.x) * nx + (m.pos[1] - best.y) * ny) || 1;
    const lv = levelsFor(cat, app.project.fit);
    app.edit(['models'], (p) => { const q = p.models.placed.find((x) => x.id === m.id)!; q.pos[0] = best!.x + nx * this.trackOffset * side; q.pos[1] = best!.y + ny * this.trackOffset * side; q.rot[2] = best!.h; q.pos[2] = lv.formation + app.riseAt(best!.x, best!.y); });
  }

  private snapToEdge(m: PlacedModel) {
    const rings = this.app.board.rings;
    let best: { p: Vec2; a: Vec2; b: Vec2 } | null = null, bd = Infinity;
    for (const r of rings) for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length];
      const d = distToSegment([m.pos[0], m.pos[1]], a, b);
      if (d < bd) { bd = d; best = { p: [m.pos[0], m.pos[1]], a, b }; }
    }
    if (!best) return;
    const { a, b } = best;
    const L = dist(a, b); const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    const t = Math.max(0, Math.min(L, (m.pos[0] - a[0]) * ux + (m.pos[1] - a[1]) * uy));
    const lb = localBounds(this.app, m);
    const half = lb ? ((lb.max[1] - lb.min[1]) / 2) * m.scale[1] : 10;
    // inward normal of a CCW outer ring is to the left
    const nx = -uy, ny = ux;
    this.app.edit(['models'], (p) => { const q = p.models.placed.find((x) => x.id === m.id)!; q.pos[0] = a[0] + ux * t + nx * (half + 1); q.pos[1] = a[1] + uy * t + ny * (half + 1); q.rot[2] = (Math.atan2(uy, ux) * 180) / Math.PI; });
  }

  private stackOnModel(m: PlacedModel) {
    const others = this.app.project.models.placed.filter((x) => x.id !== m.id);
    if (!others.length) return;
    const o = others.sort((a, b) => Math.hypot(a.pos[0] - m.pos[0], a.pos[1] - m.pos[1]) - Math.hypot(b.pos[0] - m.pos[0], b.pos[1] - m.pos[1]))[0];
    const top = Math.max(...(worldCorners(this.app, o) ?? [[0, 0, 0]]).map((c) => c[2]));
    const lb = localBounds(this.app, m);
    this.app.edit(['models'], (p) => { const q = p.models.placed.find((x) => x.id === m.id)!; q.pos[0] = o.pos[0]; q.pos[1] = o.pos[1]; q.pos[2] = top - (lb ? lb.min[2] * q.scale[2] : 0); });
  }

  // ---------------- Print ----------------
  private printTab(): Nodes {
    const app = this.app, p = app.project;
    const pr = p.printer, ps = p.print, j = p.joints, fx = p.fixing;
    const S = (fn: (q: typeof p) => void) => app.edit(['settings'], fn);
    const out: Nodes = [
      h3('Printer'),
      numRow('Bed X', pr.bedX, (v) => S((q) => { q.printer.bedX = v; }), { unit: 'mm' }),
      numRow('Bed Y', pr.bedY, (v) => S((q) => { q.printer.bedY = v; }), { unit: 'mm' }),
      numRow('Max height', pr.maxZ, (v) => S((q) => { q.printer.maxZ = v; }), { unit: 'mm' }),
      numRow('Bed margin (brim)', pr.margin, (v) => S((q) => { q.printer.margin = v; }), { unit: 'mm' }),
      selRow('Nozzle', String(pr.nozzle ?? 0.4), NOZZLES.map((n) => [String(n), `${n} mm`] as [string, string]), (v) => app.edit(['estimate'], (q) => { q.printer.nozzle = parseFloat(v); }),
        'A bigger nozzle lays thicker lines and layers, so it prints faster (by how much depends on how fast your hotend melts plastic), and terrain needs little fine detail. Changing it keeps the built tiles: only the estimate below changes.'),
      ...this.nozzleSection(),
      h3('Print settings'),
      numRow('Terrain mesh tolerance', ps.meshTolerance ?? 0.1, (v) => S((q) => { q.print.meshTolerance = Math.max(0, v); }), { unit: 'mm', hint: 'Flat and gently sloping ground is meshed with fewer, larger triangles as long as it stays within this height of the full-detail surface. Keep it under your layer height; 0 turns it off.' }),
      numRow('Minimum floor', ps.minFloor, (v) => S((q) => { q.print.minFloor = v; }), { unit: 'mm' }),
      numRow('Wall / roof thickness', ps.wall, (v) => S((q) => { q.print.wall = v; }), { unit: 'mm' }),
      numRow('Fit tolerance', ps.tolerance, (v) => S((q) => { q.print.tolerance = v; }), { unit: 'mm' }),
      chkRow('Hollow tiles', ps.hollow, (v) => S((q) => { q.print.hollow = v; }), 'Shell plus internal ribs, open underneath with a solid bottom rim.'),
      ps.hollow ? numRow('Rib spacing', ps.ribSpacing, (v) => S((q) => { q.print.ribSpacing = v; }), { unit: 'mm', hint: 'Each cell between the ribs gets one flat ceiling, a bridge from rib to rib, so keep this at or below your printer\'s comfortable bridge length.' }) : null,
      ps.hollow ? numRow('Rib thickness', ps.ribThickness, (v) => S((q) => { q.print.ribThickness = v; }), { unit: 'mm' }) : null,
      numRow('Wire hole width', ps.wireHole, (v) => S((q) => { q.print.wireHole = v; }), { unit: 'mm' }),
      chkRow('Underside labels', ps.labels, (v) => S((q) => { q.print.labels = v; })),
      h3('Tile-to-tile joints'),
      selRow<JointStyle>('Style', j.style, [['none', 'None'], ['pins', 'Alignment pins'], ['puzzle', 'Puzzle tabs'], ['magnets', 'Magnets']], (v) => S((q) => { q.joints.style = v; })),
    ];
    if (j.style === 'pins') out.push(
      numRow('Pin diameter', j.pins.diameter, (v) => S((q) => { q.joints.pins.diameter = v; }), { unit: 'mm' }),
      numRow('Pin length', j.pins.length, (v) => S((q) => { q.joints.pins.length = v; }), { unit: 'mm' }),
      numRow('Spacing', j.pins.spacing, (v) => S((q) => { q.joints.pins.spacing = v; }), { unit: 'mm' }),
      numRow('Clearance', j.pins.clearance, (v) => S((q) => { q.joints.pins.clearance = v; }), { unit: 'mm' }),
      chkRow('Print the pins', j.pins.printed, (v) => S((q) => { q.joints.pins.printed = v; }), 'Off = bought dowels or filament offcuts.'));
    if (j.style === 'puzzle') out.push(
      numRow('Tab size', j.puzzle.size, (v) => S((q) => { q.joints.puzzle.size = v; }), { unit: 'mm' }),
      numRow('Tabs per edge', j.puzzle.perEdge, (v) => S((q) => { q.joints.puzzle.perEdge = Math.max(1, Math.round(v)); }), {}),
      numRow('Clearance', j.puzzle.clearance, (v) => S((q) => { q.joints.puzzle.clearance = v; }), { unit: 'mm' }));
    if (j.style === 'magnets') out.push(
      numRow('Magnet diameter', j.magnets.diameter, (v) => S((q) => { q.joints.magnets.diameter = v; }), { unit: 'mm' }),
      numRow('Magnet thickness', j.magnets.thickness, (v) => S((q) => { q.joints.magnets.thickness = v; }), { unit: 'mm' }),
      numRow('Spacing', j.magnets.spacing, (v) => S((q) => { q.joints.magnets.spacing = v; }), { unit: 'mm' }),
      numRow('Clearance', j.magnets.clearance, (v) => S((q) => { q.joints.magnets.clearance = v; }), { unit: 'mm' }),
      numRow('Skin at the seam face', j.magnets.skin, (v) => S((q) => { q.joints.magnets.skin = v; }), { unit: 'mm' }));
    out.push(h3('Fixing tiles to the board'),
      selRow<FixingStyle>('Style', fx.style, [['glue', 'Glue'], ['screws', 'Screws from below'], ['pins', 'Locating pins']], (v) => S((q) => { q.fixing.style = v; })));
    if (fx.style === 'glue') out.push(numRow('Bottom rim width', fx.glue.rimWidth, (v) => S((q) => { q.fixing.glue.rimWidth = v; }), { unit: 'mm' }));
    if (fx.style === 'screws') out.push(
      textRow('Screw', fx.screws.size, (v) => S((q) => { q.fixing.screws.size = v; })),
      chkRow('Heat-set inserts', fx.screws.insert, (v) => S((q) => { q.fixing.screws.insert = v; })),
      fx.screws.insert ? numRow('Insert hole diameter', fx.screws.insertDiameter, (v) => S((q) => { q.fixing.screws.insertDiameter = v; }), { unit: 'mm' }) : numRow('Pilot hole diameter', fx.screws.pilot, (v) => S((q) => { q.fixing.screws.pilot = v; }), { unit: 'mm' }),
      fx.screws.insert ? numRow('Insert depth', fx.screws.insertDepth, (v) => S((q) => { q.fixing.screws.insertDepth = v; }), { unit: 'mm' }) : numRow('Boss depth', fx.screws.bossDepth, (v) => S((q) => { q.fixing.screws.bossDepth = v; }), { unit: 'mm' }),
      numRow('Spacing', fx.screws.spacing, (v) => S((q) => { q.fixing.screws.spacing = v; }), { unit: 'mm' }),
      chkRow("Use the board's holes", fx.screws.useBoardHoles, (v) => S((q) => { q.fixing.screws.useBoardHoles = v; }), `${app.board.holes.filter((h) => h.kind !== 'pin').length} found on the board`));
    if (fx.style === 'pins') out.push(
      numRow('Pin diameter', fx.pins.diameter, (v) => S((q) => { q.fixing.pins.diameter = v; }), { unit: 'mm' }),
      numRow('Hole depth', fx.pins.depth, (v) => S((q) => { q.fixing.pins.depth = v; }), { unit: 'mm' }),
      numRow('Clearance', fx.pins.clearance, (v) => S((q) => { q.fixing.pins.clearance = v; }), { unit: 'mm' }),
      numRow('Spacing', fx.pins.spacing, (v) => S((q) => { q.fixing.pins.spacing = v; }), { unit: 'mm' }),
      chkRow("Use the board's pins", fx.pins.useBoardHoles, (v) => S((q) => { q.fixing.pins.useBoardHoles = v; })));
    if (fx.style !== 'glue') out.push(chkRow('Printed drilling-template pieces', fx.templatePieces, (v) => S((q) => { q.fixing.templatePieces = v; }), 'A 1:1 PDF template is always included.'));
    out.push(...this.filamentSection());
    out.push(...this.testFitSection());
    out.push(h3('Build'), el('div', { class: 'btns' },
      btn(app.buildState.running ? 'Building…' : 'Build all tiles', () => app.runBuild(), 'primary'),
      app.preview ? btn('Build one tile…', async () => {
        const ids = app.preview!.tiling.tiles.map((t) => t.id);
        const id = (await askText(`Which tile? (${ids.join(', ')})`, '', { ok: 'Build' }))?.trim().toUpperCase();
        if (!id) return;
        if (!ids.includes(id)) { void showMessage(`There's no tile ${id}. The tiles are ${ids.join(', ')}.`); return; }
        app.runBuild([id]);
      }) : null),
      this.progressEl());
    const b = app.build;
    if (b) {
      const est = estimate(b.parts, pr.nozzle ?? 0.4, p.filament);
      out.push(el('table', {}, el('tr', {}, el('th', {}, 'Part'), el('th', {}, 'Size (mm)'), el('th', {}, 'Filament'), el('th', {}, 'Fits')),
        ...b.parts.map((part, i) => el('tr', { style: 'cursor:pointer', onclick: () => app.select({ kind: 'part', name: part.name }), class: app.selection?.kind === 'part' && app.selection.name === part.name ? 'good' : '' },
          el('td', {}, `${part.name}${part.qty > 1 ? ` ×${part.qty}` : ''}`), el('td', {}, part.size.map((v) => v.toFixed(0)).join('×')),
          el('td', { title: `about ${formatHours(est.parts[i].hours)} to print` }, formatGrams(est.parts[i].grams * Math.max(1, part.qty))),
          el('td', { class: part.fits ? 'good' : 'bad' }, part.fits ? 'yes' : 'no')))));
      const over = b.parts.filter((x) => x.overhangArea > 50);
      if (over.length) out.push(el('div', { class: 'warn' }, `Overhangs steeper than 45° on: ${over.map((x) => `${x.name} (${x.overhangArea.toFixed(0)} mm²)`).join(', ')}`));
      if (b.warnings.length) out.push(h3('Warnings'), el('ul', { class: 'warnings' }, ...b.warnings.map((w) => el('li', {}, w))));
      out.push(h3('Hardware'), el('ul', {}, ...b.hardware.map((h) => el('li', {}, `${h.qty} × ${h.item}${h.note ? ` (${h.note})` : ''}`))));
    }
    return out;
  }

  /** What this nozzle wants: the app's print settings that differ, with a button to use them, and the slicer's. */
  private nozzleSection(): Nodes {
    const app = this.app, p = app.project, ps = p.print, rec = recommend(p.printer.nozzle ?? 0.4);
    const names: [keyof typeof rec.print, string][] = [['wall', 'Wall / roof thickness'], ['ribThickness', 'Rib thickness'], ['ribSpacing', 'Rib spacing'], ['minFloor', 'Minimum floor'], ['meshTolerance', 'Terrain mesh tolerance'], ['tolerance', 'Fit tolerance']];
    const diffs = names.filter(([k]) => Math.abs((ps[k] ?? 0) - rec.print[k]) > 1e-6);
    const out: Nodes = [h3(`Settings for a ${rec.nozzle} mm nozzle`)];
    if (diffs.length) out.push(
      el('ul', { class: 'diff' }, ...diffs.map(([k, label]) => el('li', {}, `${label}: ${+(ps[k] ?? 0).toFixed(2)} → ${rec.print[k]} mm`))),
      el('div', { class: 'btns' }, btn('Use these settings', () => app.edit(['settings'], (q) => { Object.assign(q.print, rec.print); }), 'primary')),
      hint('Walls a whole number of lines wide print as clean perimeters with no slow gap fill; thinner ribs further apart save the most plastic on tall tiles. Build the tiles again afterwards. (Undo puts the old settings back.)'));
    else out.push(el('div', { class: 'muted' }, 'The print settings below already suit this nozzle.'));
    out.push(el('div', { class: 'muted' }, 'In your slicer:'), el('ul', {},
      el('li', {}, `Layer height ${rec.layer} mm (${rec.layerRange[0]}–${rec.layerRange[1]}); variable layer height saves more on tall tiles`),
      el('li', {}, `Line width ${rec.lineWidth} mm, ${rec.wallLines} perimeters, ${rec.topBottomLayers} top and bottom layers`),
      el('li', {}, `Infill ${p.filament.infill}% gyroid (it only fills the few solid places, such as under the track)`),
      el('li', {}, `Max volumetric speed about ${rec.maxFlow} mm³/s on a standard hotend${p.filament.material === 'PLA+' ? '; PLA+ flows a little stiffer than PLA, so print 5–10 °C hotter when you push it' : ''}`)));
    return out;
  }

  /** The filament: what it is, and how much the built parts take. */
  private filamentSection(): Nodes {
    const app = this.app, p = app.project, f = p.filament, rec = recommend(p.printer.nozzle ?? 0.4);
    const S = (fn: (q: typeof p) => void) => app.edit(['estimate'], fn);
    const out: Nodes = [h3('Filament'),
      selRow<Material>('Material', f.material, (Object.keys(DENSITY) as Material[]).map((m) => [m, m]), (v) => S((q) => { q.filament.material = v; })),
      selRow('Diameter', String(f.diameter), [['1.75', '1.75 mm'], ['2.85', '2.85 mm']], (v) => S((q) => { q.filament.diameter = parseFloat(v); })),
      numRow('Infill', f.infill, (v) => S((q) => { q.filament.infill = Math.max(0, Math.min(100, v)); }), { unit: '%' }),
      numRow('Walls', f.walls, (v) => S((q) => { q.filament.walls = Math.max(1, Math.min(10, Math.round(v))); }), { hint: "Your slicer's wall loops (perimeters). Set this and the infill as in your slicer profile, so the estimate matches it." }),
      numRow('Price per kg', f.pricePerKg, (v) => S((q) => { q.filament.pricePerKg = Math.max(0, v); }), { hint: 'Leave at 0 to skip the cost.' }),
      numRow('Average print speed', f.flow || +rec.avgFlow.toFixed(1), (v) => S((q) => { q.filament.flow = Math.max(0, +v.toFixed(2)) === +rec.avgFlow.toFixed(1) ? 0 : Math.max(0, v); }), { unit: 'mm³/s', hint: 'For the time estimate: plastic laid per second over a whole print, travel and slow-downs included. To match your printer, slice one tile and divide its filament volume by its print time.' }),
    ];
    const b = app.build;
    if (!b || b.testFit) { out.push(el('div', { class: 'muted' }, 'Build the tiles to see how much filament they take.')); return out; }
    const est = estimate(b.parts, p.printer.nozzle ?? 0.4, f);
    const built = new Set(b.parts.filter((x) => x.tile && (x.kind === 'tile' || x.kind === 'layer')).map((x) => x.tile)).size;
    const all = b.tiling.tiles.length;
    const spools = est.grams / 1000;
    out.push(el('div', { class: 'stat' },
      el('strong', {}, `About ${formatGrams(est.grams)} of ${f.material}`),
      ` · ${Math.round(est.metres).toLocaleString()} m of ${f.diameter} mm filament · ${spools <= 1 ? 'under one 1 kg spool' : `${Math.ceil(spools)} spools of 1 kg`}${f.pricePerKg > 0 ? ` · about ${(est.cost).toFixed(2)} in filament` : ''}`),
      el('div', { class: 'muted' }, `Roughly ${formatHours(est.hours)} of printing with a ${rec.nozzle} mm nozzle (at ${(f.flow || rec.avgFlow).toFixed(1)} mm³/s on average); the longest part is ${b.parts.length ? `${b.parts[est.parts.reduce((m, x, i) => (x.hours > est.parts[m].hours ? i : m), 0)].name}, about ${formatHours(Math.max(...est.parts.map((x) => x.hours)))}` : 'none'}.`),
      built < all ? el('div', { class: 'warn' }, `Only ${built} of the ${all} tiles are built: build all tiles for the whole board.`) : null,
      hint('Worked out by slicing each part coarsely: solid walls, roofs and floors, and infill in the rest. Usually within 5% of the slicer for each tile. Supports, brims and purging are not counted.'));
    return out;
  }

  private tf = { a: '', b: '', depth: 30, cap: true, capZ: 0 };

  /** Pick two neighbouring tiles and build a strip of each along their shared edge. */
  private testFitSection(): Nodes {
    const app = this.app;
    const tiling = app.preview?.tiling ?? app.lastTiling;
    const out: Nodes = [h3('Test fit'), hint('Before printing everything, print a strip of two neighbouring tiles along the edge they share: solid, cut off just above the track, with the real seat, wire holes and joints. Use it to check the track and joints fit.')];
    if (!tiling) { out.push(el('div', { class: 'muted' }, 'Waiting for the fit preview to lay out the tiles…')); return out; }
    const ids = tiling.tiles.map((t) => t.id);
    const tf = this.tf;
    if (!ids.includes(tf.a)) {
      // default: the first seam the track crosses, else the first seam
      const lines = (app.preview ?? app.build)?.fit.centrelines ?? [];
      const crosses = (s: typeof tiling.seams[number]) => lines.some((l) => l.some(([x, y], k) => k > 0 && (s.axis === 'x' ? (l[k - 1][0] - s.at) * (x - s.at) <= 0 && y >= s.from && y <= s.to : (l[k - 1][1] - s.at) * (y - s.at) <= 0 && x >= s.from && x <= s.to)));
      const s0 = tiling.seams.find(crosses) ?? tiling.seams[0];
      tf.a = s0?.a ?? ids[0]; tf.b = s0?.b ?? '';
    }
    const neighbours = [...new Set(tiling.seams.filter((s) => s.a === tf.a || s.b === tf.a).map((s) => (s.a === tf.a ? s.b : s.a)))].sort();
    if (!neighbours.includes(tf.b)) tf.b = neighbours[0] ?? '';
    if (!tf.capZ) tf.capZ = Math.round(levelsFor(app.cat, app.project.fit).railTop + 5);
    app.testPair = tf.b ? [tf.a, tf.b] : null;
    out.push(
      selRow('First tile', tf.a, ids.map((i) => [i, i] as [string, string]), (v) => { tf.a = v; this.render(); app.changed(['selection']); }),
      selRow('Neighbour', tf.b, neighbours.map((i) => [i, i] as [string, string]), (v) => { tf.b = v; this.render(); app.changed(['selection']); }),
      numRow('Strip width (each side of the edge)', tf.depth, (v) => { tf.depth = Math.max(10, v); }, { unit: 'mm' }),
      chkRow('Cut off the strips at a height', tf.cap, (v) => { tf.cap = v; this.render(); }, 'Keeps the track seat, seam and joints; skips mountains so it prints fast.'),
      tf.cap ? numRow('Cut-off height', tf.capZ, (v) => { tf.capZ = Math.max(1, v); }, { unit: 'mm', hint: `Rail top is ${levelsFor(app.cat, app.project.fit).railTop.toFixed(1)} mm above the board.` }) : null,
      el('div', { class: 'btns' }, btn(app.buildState.running ? 'Building…' : `Build test strips for ${tf.a} + ${tf.b}`, () => { if (tf.b) void app.runTestFit(tf.a, tf.b, tf.depth, tf.cap ? tf.capZ : null); }, 'primary')),
    );
    if (app.build?.testFit) {
      out.push(el('div', { class: 'btns' }, btn('Download test strips (.zip)', async () => {
        const z = await exportTestZip(app.project, app.build!);
        download(`test-fit-${app.build!.testFit!.a}-${app.build!.testFit!.b}.zip`, z, 'application/zip');
      }, 'primary')));
    }
    return out;
  }

  // ---------------- Export ----------------
  private exportTab(): Nodes {
    const app = this.app, p = app.project;
    const out: Nodes = [h3('Export'),
      selRow('Mesh format', p.exportFormat, [['3mf', '3MF'], ['stl', 'STL']], (v) => app.edit(['settings'], (q) => { q.exportFormat = v; })),
      selRow('Template paper', this.paper, [['a4', 'A4'], ['letter', 'US Letter']], (v) => { this.paper = v; }),
    ];
    if (!app.build) {
      out.push(el('div', { class: 'warn' }, 'Build the tiles first (Finalize tab).'), el('div', { class: 'btns' }, btn('Build all tiles', () => { app.runBuild(); this.show('print'); }, 'primary')));
      out.push(el('div', { class: 'btns' }, btn('Download parts list only', () => download('parts-list.csv', partsList(p, null), 'text/csv'))));
      return out;
    }
    const b = app.build;
    if (b.testFit) {
      out.push(el('div', { class: 'warn' }, `The current build is a test fit of ${b.testFit.a} and ${b.testFit.b}. Build all tiles (Finalize tab) to export the full set.`),
        el('div', { class: 'btns' }, btn('Download test strips (.zip)', async () => download(`test-fit-${b.testFit!.a}-${b.testFit!.b}.zip`, await exportTestZip(p, b), 'application/zip'), 'primary'),
          btn('Build all tiles', () => { app.runBuild(); this.show('print'); })));
      return out;
    }
    out.push(el('div', { class: 'btns' },
      btn('Download everything (.zip)', async () => {
        app.setStatus('Packing zip…');
        try { const z = await exportZip(p, app.board, b, app.assets, this.paper); download(`${p.name.replace(/[^\w.-]+/g, '_')}.zip`, z, 'application/zip'); app.setStatus('Zip ready'); }
        catch (e) { void showMessage((e as Error).message, 'Could not make the zip'); }
      }, 'primary'),
      btn('Parts list (.csv)', () => download('parts-list.csv', partsList(p, b), 'text/csv'))),
      hint('The zip holds one file per tile, lid and separate part, the assembly map (PNG and PDF), the drilling template if needed, the parts and hardware list, and the project file.'),
      (() => { const est = estimate(b.parts, p.printer.nozzle ?? 0.4, p.filament); return el('div', { class: 'muted' }, `Filament: about ${formatGrams(est.grams)} of ${p.filament.material} (${Math.round(est.metres).toLocaleString()} m), roughly ${formatHours(est.hours)} of printing with a ${p.printer.nozzle ?? 0.4} mm nozzle. See the Finalize tab.`); })(),
      h3('Assembly map'));
    if (!this.mapURL) {
      const c = document.createElement('canvas'); c.width = 1200; c.height = 10;
      const { height } = drawAssemblyMap(c.getContext('2d')!, p, app.board, b, { width: 1200 });
      c.height = height; drawAssemblyMap(c.getContext('2d')!, p, app.board, b, { width: 1200 });
      this.mapURL = c.toDataURL();
      app.on((k) => { if (k.has('build')) this.mapURL = ''; });
    }
    out.push(el('img', { src: this.mapURL, style: 'width:100%;border:1px solid var(--line);border-radius:6px', alt: 'Assembly map preview' }));
    return out;
  }
}

/** Group a tab's flat node list into cards: each <h3> starts a new card holding it and what follows. */
function cards(nodes: Node[]): Node[] {
  const out: Node[] = [];
  let cur: HTMLElement | null = null;
  for (const n of nodes) {
    if (n instanceof HTMLHeadingElement && n.tagName === 'H3') { cur = el('section', { class: 'card' }); out.push(cur); }
    if (!cur) { cur = el('section', { class: 'card' }); out.push(cur); }
    cur.append(n);
  }
  return out;
}
