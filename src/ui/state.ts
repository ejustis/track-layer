import type { ManifoldToplevel } from 'manifold-3d';
import type { Project } from '../project/types';
import { Assets, autosave, saveLandscape, loadLandscape, packFloats, migrate } from '../project/store';
import { Snapshot, makeSnapshot } from '../project/snapshots';
import { defaultProject } from '../project/defaults';
import { projectBoard, projectTerrain, baseTerrain, editsGrid, addEdits, previewCell, withLandforms, landformKey } from '../project/derive';
import type { Board } from '../board/board';
import { HeightGrid, applyBrush, BrushKind, sample, makeGrid } from '../terrain/heightgrid';
import { getCatalog, Catalog } from '../catalog/catalog';
import type { BuildOutput, BuildInput } from '../pipeline/build';
import type { Warning } from './warnings';
import { BuildClient, Superseded } from '../pipeline/client';
import { unpackMesh } from '../project/store';
import type { TriMesh } from '../geometry/mesh';
import { boardBounds } from '../board/board';
import type { Tiling } from '../pipeline/tiling';
import { uid } from '../core';
import { bridgeCaps, straightSettings } from '../terrain/fit';
import { trackRise, RiseProfile, RiseGrid, riseGrid, riseAt } from '../terrain/grade';
import { updateRoutes } from '../scenery/switchbacks';
import { updateStraights } from '../scenery/flatten';
import { worldPieces } from '../track/layout';
import type { TrackPins } from '../scenery/flatten';
import { modelAreas } from './modelutil';
import { time, timeAsync } from '../perf';

/** 'terrain-edit' = a brush stroke: the cached base terrain stays, only the edited cells change. */
/** ('estimate': the nozzle and filament, which only change the filament estimate, not the parts) */
export type ChangeKind = 'layout' | 'board' | 'terrain' | 'terrain-edit' | 'models' | 'settings' | 'estimate' | 'build' | 'selection' | 'preview' | 'project' | 'measure' | 'snapshots' | 'areas' | 'sim';

export type Selection =
  | { kind: 'piece'; id: string }
  | { kind: 'model'; id: string }
  | { kind: 'tunnel'; id: string }
  | { kind: 'bridge'; id: string }
  | { kind: 'area'; id: string }
  | { kind: 'part'; name: string }
  | null;

type Listener = (kinds: Set<ChangeKind>) => void;

/** Grid-index rectangle touched by the last brush step (for partial redraws). */
export interface CellRect { i0: number; i1: number; j0: number; j1: number }

export class App {
  project: Project;
  assets: Assets = new Map();
  /** Saved versions of this project, oldest first. */
  snapshots: Snapshot[] = [];
  wasm: ManifoldToplevel | null = null;
  selection: Selection = null;
  /** What the app currently flags (set by the warnings button), highlighted in the 2D plan and 3D view. */
  warnings: Warning[] = [];
  /** Highlight warnings on the board. */
  showWarnings = true;
  /** The warning the pointer is over in the warnings list: drawn stronger than the rest. */
  warnFocus: Warning | null = null;
  preview: BuildOutput | null = null;
  build: BuildOutput | null = null;
  /** Last tiling seen, kept while a new preview is computing so seams don't flicker. */
  lastTiling: Tiling | null = null;
  buildState: { running: boolean; msg: string; frac: number; error?: string } = { running: false, msg: '', frac: 0 };
  previewState: { running: boolean; error?: string; ms?: number } = { running: false };
  /** Bumped whenever the displayed terrain changes (base, edits or a new fit preview). */
  terrainVersion = 0;
  /** Bumped whenever the scenery areas change. */
  areasVersion = 0;
  /** Bumped whenever track, board or check-relevant settings change. */
  layoutVersion = 0;
  /** Bumped whenever the terrain changes (cache key for the track's grade). */
  private terrainSerial = 0;
  private lfKey = '';
  /** Cells changed by the latest brush step, or null for a full change. */
  dirtyRect: CellRect | null = null;
  autoPreview = true;
  /** Tiles picked for a test fit (highlighted in the 2D view). */
  testPair: [string, string] | null = null;
  status = '';
  /** Rebuild the tiles automatically, at most once every `every` seconds, after changes (a UI preference). */
  autoBuild: { on: boolean; every: number } = loadAutoBuild();
  /** True when the inputs have changed since the last full build (or there hasn't been one). */
  buildStale = true;
  private inputVersion = 0;
  private autoTimer: number | undefined;
  /** Bumped when a different project is loaded or started (not on undo/redo). */
  projectSerial = 0;
  private listeners: Listener[] = [];
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private boardCache: Board | null = null;
  private baseCache: HeightGrid | null = null;
  private terrainCache: HeightGrid | null = null;
  private stroke: { edits: HeightGrid } | null = null;
  private saveTimer: number | undefined;
  private previewTimer: number | undefined;
  private previewSeq = 0;
  private client = new BuildClient();
  private pending = new Set<ChangeKind>();
  private raf = 0;

  constructor(p?: Project) { this.project = p ?? defaultProject('N'); }

  get cat(): Catalog { return getCatalog(this.project.scale); }

  private capsCache: { key: string; caps: TrackPins } | null = null;
  /** Where the track bridges water (river levels stay under the decks), for the 2D/3D markers. */
  get waterCaps(): TrackPins {
    const rise = this.rise, key = this.riseKey();
    if (this.capsCache?.key !== key) this.capsCache = { key, caps: bridgeCaps(this.cat, worldPieces(this.cat, this.project.layout), this.project.fit, this.project.tunnels, this.project.bridges ?? [], rise, this.project.print.minFloor) };
    return this.capsCache.caps;
  }

  private riseCache: { key: string; rise: RiseProfile; grid: RiseGrid } | null = null;
  private riseKey(): string {
    const p = this.project;
    const waters = p.areas.filter((a) => a.kind === 'water' || a.kind === 'river');
    return `${this.layoutVersion}|${this.terrainSerial}|${JSON.stringify(p.fit)}|${JSON.stringify(p.tunnels)}|${JSON.stringify(p.bridges ?? [])}|${JSON.stringify(waters.map((a) => [a.pts, a.width, a.shape]))}`;
  }
  private riseNow() {
    const key = this.riseKey();
    if (this.riseCache?.key !== key) {
      const wps = worldPieces(this.cat, this.project.layout), t = this.terrain;
      const rise = trackRise(this.cat, wps, t, this.project.fit, this.project.tunnels, this.project.bridges ?? [], this.project.areas);
      const flat = (this.cat.constants.roadbedWidth / 2) + this.project.fit.shoulder;
      this.riseCache = { key, rise, grid: riseGrid(rise, wps, t, flat, Math.max(10, this.project.fit.bankBlend ?? 30)) };
    }
    return this.riseCache;
  }
  /** The track's grade (rise above the formation height at each piece end), from the terrain as it is now. */
  get rise(): RiseProfile { return this.riseNow().rise; }
  /** The rise as a grid: the last fit's when there is one, else worked out from the terrain. */
  get riseGrid(): RiseGrid { return this.preview?.fit.riseGrid ?? this.riseNow().grid; }
  /** Rise of the track above the formation height near (x, y). */
  riseAt(x: number, y: number): number { return riseAt(this.riseGrid, x, y); }

  get board(): Board {
    if (!this.boardCache) this.boardCache = projectBoard(this.project, this.wasm ?? undefined);
    return this.boardCache;
  }

  /** Cell size of the terrain shown while editing. */
  get previewCell(): number { return previewCell(this.project, this.board); }

  /** Terrain before fitting, at preview resolution, with brush edits. Brush strokes modify it in place. */
  get terrain(): HeightGrid {
    if (!this.terrainCache) {
      if (!this.baseCache) this.baseCache = baseTerrain(this.project, this.assets, this.board, this.previewCell);
      this.terrainCache = addEdits(withLandforms(this.project, this.baseCache), editsGrid(this.project, this.assets, this.board));
      this.lfKey = landformKey(this.project);
    }
    return this.terrainCache;
  }

  on(l: Listener) { this.listeners.push(l); }

  /** Record an undo point, run the mutation, then notify. */
  edit(kinds: ChangeKind[], fn: (p: Project) => void, undoable = true) {
    if (undoable) {
      this.undoStack.push(JSON.stringify(this.project));
      if (this.undoStack.length > 100) this.undoStack.shift();
      this.redoStack = [];
    }
    fn(this.project);
    this.changed(kinds);
  }

  changed(kinds: ChangeKind[]) {
    let previewStale = false;
    // a plateau, mesa or butte changed: the terrain itself changes (and every view of it)
    if (kinds.includes('areas') && !kinds.includes('terrain') && this.terrainCache && this.lfKey !== landformKey(this.project)) kinds = [...kinds, 'terrain'];
    for (const k of kinds) {
      if (k === 'board' || k === 'project') { this.boardCache = null; this.baseCache = null; this.terrainCache = null; this.terrainSerial++; }
      if (k === 'terrain') {
        // landform-only change: the base terrain stays, the terrain is rebuilt on it
        if (!(kinds.includes('areas') && this.lfKey !== landformKey(this.project))) this.baseCache = null;
        this.terrainCache = null; this.terrainSerial++;
      }
      if (k === 'board' || k === 'terrain' || k === 'terrain-edit' || k === 'project') this.terrainVersion++;
      if (k === 'layout' || k === 'board' || k === 'settings' || k === 'project') this.layoutVersion++;
      if (k === 'areas' || k === 'project') this.areasVersion++;
      if (k !== 'terrain-edit') this.dirtyRect = null;
      if (['layout', 'board', 'terrain', 'terrain-edit', 'models', 'settings', 'project', 'areas'].includes(k)) {
        // results are stale once inputs change
        if (this.build) { this.build = null; this.pending.add('build'); }
        this.inputVersion++;
        if (!this.buildStale) { this.buildStale = true; this.pending.add('build'); }
        this.scheduleAutoBuild();
      }
      if (['layout', 'board', 'terrain', 'terrain-edit', 'settings', 'project', 'areas'].includes(k) || (k === 'models' && this.project.models.placed.some((m) => m.flatten))) {
        if (this.preview) { this.lastTiling = this.preview.tiling; this.preview = null; this.terrainVersion++; }
        this.pending.add('preview');
        previewStale = true;
      }
      if (k === 'project') { this.build = null; this.lastTiling = null; }
      this.pending.add(k);
    }
    // roads and paths with switchbacks: re-wind them when their line or the ground under them changes
    // (and roads over water run straight across it, whose stretch depends on the bridge settings too)
    if (!this.stroke && kinds.some((k) => k === 'areas' || k === 'terrain' || k === 'project' || k === 'board' || k === 'settings')) this.rewind();
    if (previewStale && !this.stroke) this.schedulePreview();
    if (kinds.some((k) => !['selection', 'build', 'preview', 'terrain-edit'].includes(k))) this.scheduleSave();
    if (!this.raf) this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const ks = new Set(this.pending); this.pending.clear();
      for (const l of this.listeners) l(ks);
      this.dirtyRect = null; // consumed by this round of listeners
    });
  }

  /** Debounced live fit preview (latest request wins in a persistent worker). */
  schedulePreview(delay = 150) {
    if (!this.autoPreview) return;
    clearTimeout(this.previewTimer);
    this.previewTimer = window.setTimeout(() => { void this.runPreview(); }, delay);
  }

  // ---------- brush strokes ----------

  /** Start a stroke: one undo step covers the whole stroke. */
  beginStroke() {
    this.undoStack.push(JSON.stringify(this.project));
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    const t = this.terrain;
    // edits live on the preview lattice; carry over earlier edits (resampled if the lattice moved)
    const edits = makeGrid((t.nx - 1) * t.cell, (t.ny - 1) * t.cell, t.cell, t.x0, t.y0, 0);
    const old = editsGrid(this.project, this.assets, this.board);
    if (old) {
      const same = old.nx === edits.nx && old.ny === edits.ny && old.cell === edits.cell;
      for (let j = 0; j < edits.ny; j++) for (let i = 0; i < edits.nx; i++) {
        const k = j * edits.nx + i;
        edits.h[k] = same ? old.h[k] : sample(old, edits.x0 + i * edits.cell, edits.y0 + j * edits.cell);
      }
    }
    this.stroke = { edits };
    clearTimeout(this.previewTimer);
  }

  /** Apply one brush step to the shown terrain and the edits delta, touching only the brush's cells. */
  strokeAt(kind: BrushKind, x: number, y: number, radius: number, strength: number) {
    if (!this.stroke) this.beginStroke();
    const t = this.terrain, e = this.stroke!.edits;
    const r = Math.ceil(radius / t.cell) + 1;
    const ci = Math.round((x - t.x0) / t.cell), cj = Math.round((y - t.y0) / t.cell);
    const rect = { i0: Math.max(0, ci - r), i1: Math.min(t.nx - 1, ci + r), j0: Math.max(0, cj - r), j1: Math.min(t.ny - 1, cj + r) };
    const before: number[] = [];
    for (let j = rect.j0; j <= rect.j1; j++) for (let i = rect.i0; i <= rect.i1; i++) before.push(t.h[j * t.nx + i]);
    applyBrush(t, kind, x, y, radius, strength, kind === 'flatten' ? sample(t, x, y) : undefined);
    let n = 0;
    for (let j = rect.j0; j <= rect.j1; j++) for (let i = rect.i0; i <= rect.i1; i++) { const k = j * t.nx + i; e.h[k] += t.h[k] - before[n++]; }
    this.dirtyRect = this.dirtyRect ? { i0: Math.min(this.dirtyRect.i0, rect.i0), i1: Math.max(this.dirtyRect.i1, rect.i1), j0: Math.min(this.dirtyRect.j0, rect.j0), j1: Math.max(this.dirtyRect.j1, rect.j1) } : rect;
    this.changed(['terrain-edit']);
  }

  /** Store the edits (as a new asset, so undo can go back to the previous one), then refresh the fit. */
  endStroke() {
    if (!this.stroke) return;
    const e = this.stroke.edits;
    this.stroke = null;
    this.terrainSerial++;
    const id = uid('edits');
    this.assets.set(id, packFloats(e.h));
    this.project.terrain.editsAsset = id;
    this.project.terrain.editsLattice = { cell: e.cell, nx: e.nx, ny: e.ny };
    this.scheduleSave();
    this.rewind();
    this.schedulePreview(50);
  }

  /**
   * Re-work the switchback routes and the straight stretches over water that need it (derived parts
   * of the areas: not an undo step).
   */
  private rewind() {
    const areas = this.project.areas;
    let changed = false;
    if (areas.some((a) => a.switchbacks || a.route)) changed = updateRoutes(areas, this.terrain, this.cat.ratio, `${this.terrainSerial}:${this.previewCell}`, this.project.bridges ?? []);
    if (updateStraights(areas, this.cat.ratio, straightSettings(this.cat, this.project.fit), this.project.bridges ?? [])) changed = true;
    if (changed) { this.areasVersion++; this.pending.add('areas'); }
  }

  get stroking(): boolean { return !!this.stroke; }

  select(s: Selection) { this.selection = s; this.changed(['selection']); }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }
  undo() {
    const s = this.undoStack.pop(); if (!s) return;
    this.redoStack.push(JSON.stringify(this.project));
    const guide = this.project.guide, preview = this.project.preview;
    this.project = JSON.parse(s);
    this.project.guide = guide; // guide progress and preview settings aren't part of undo history
    this.project.preview = preview;
    this.changed(['layout', 'models', 'board', 'terrain', 'settings', 'project', 'areas']);
  }
  redo() {
    const s = this.redoStack.pop(); if (!s) return;
    this.undoStack.push(JSON.stringify(this.project));
    const guide = this.project.guide, preview = this.project.preview;
    this.project = JSON.parse(s);
    this.project.guide = guide;
    this.project.preview = preview;
    this.changed(['layout', 'models', 'board', 'terrain', 'settings', 'project', 'areas']);
  }

  /** Save guide progress (tab, seen guides) without an undo step or a re-render. */
  guideChanged() { this.scheduleSave(); }

  setStatus(s: string) { this.status = s; const el = document.getElementById('status'); if (el) el.textContent = s; }

  /** Autosave a moment after the last change, when the browser is idle. */
  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      const run = async () => {
        await timeAsync('autosave', () => autosave(this.project, this.assets, this.snapshots));
        this.setStatus(`Autosaved ${new Date().toLocaleTimeString()}`);
      };
      const ric = (window as any).requestIdleCallback as ((cb: () => void, o?: { timeout: number }) => void) | undefined;
      if (ric) ric(() => { void run(); }, { timeout: 3000 }); else void run();
    }, 1000);
  }

  replaceProject(p: Project, assets: Assets, snapshots: Snapshot[] = []) {
    this.project = p; this.assets = assets; this.snapshots = snapshots; this.selection = null; this.projectSerial++;
    this.undoStack = []; this.redoStack = [];
    this.changed(['project', 'layout', 'models', 'board', 'terrain', 'settings', 'build', 'preview', 'snapshots', 'areas']);
  }

  saveFile(): Uint8Array { return saveLandscape(this.project, this.assets, this.snapshots); }
  openFile(buf: Uint8Array) { const r = loadLandscape(buf); this.replaceProject(r.project, r.assets, r.snapshots); }

  // ---------- saved versions ----------

  saveSnapshot(name: string, auto = false): Snapshot {
    const s = makeSnapshot(this.project, name.trim() || `Version ${this.snapshots.length + 1}`, auto);
    this.snapshots = [...this.snapshots, s];
    this.changed(['snapshots']);
    return s;
  }

  /** Replace the current work with a saved version. Saves the current state first, and Undo brings it back. */
  restoreSnapshot(id: string) {
    const s = this.snapshots.find((x) => x.id === id); if (!s) return;
    const restored = migrate(JSON.parse(s.project));
    this.saveSnapshot(`Before restoring "${s.name}"`, true);
    this.edit(['layout', 'models', 'board', 'terrain', 'settings', 'project', 'areas'], (q) => {
      const guide = q.guide;
      for (const k of Object.keys(q) as (keyof Project)[]) delete (q as any)[k];
      Object.assign(q, restored, { guide });
    });
    this.selection = null;
  }

  renameSnapshot(id: string, name: string) {
    this.snapshots = this.snapshots.map((x) => (x.id === id ? { ...x, name } : x));
    this.changed(['snapshots']);
  }

  deleteSnapshot(id: string) {
    this.snapshots = this.snapshots.filter((x) => x.id !== id);
    this.changed(['snapshots']);
  }

  meshes(): Record<string, TriMesh> {
    const out: Record<string, TriMesh> = {};
    for (const m of this.project.models.library) { const a = this.assets.get(m.asset); if (a) out[m.asset] = unpackMesh(a); }
    return out;
  }

  buildInput(previewOnly: boolean, onlyTiles?: string[]): BuildInput {
    const p = this.project;
    // previews use the editing resolution; builds use full resolution
    const t = previewOnly ? this.terrain : time('full-resolution terrain', () => projectTerrain(p, this.assets, this.board));
    return {
      scale: p.scale, layout: p.layout, tunnels: p.tunnels, bridges: p.bridges, areas: [...p.areas, ...modelAreas(this)], board: this.board.rings, boardHoles: this.board.holes,
      terrain: { ...t, h: new Float32Array(t.h) }, fit: p.fit, printer: p.printer, print: p.print, joints: p.joints,
      fixing: p.fixing, lids: p.lids, models: previewOnly ? [] : p.models.placed, meshes: previewOnly ? {} : this.meshes(), previewOnly, onlyTiles,
    };
  }

  /** Fit + tiling preview at editing resolution. Newer requests supersede older ones. */
  async runPreview() {
    clearTimeout(this.previewTimer);
    this.previewState = { running: true };
    const t0 = performance.now();
    const mine = ++this.previewSeq;
    try {
      const out = await this.client.preview(this.buildInput(true));
      if (mine !== this.previewSeq || this.stroke) return; // a newer request (or a brush stroke) has replaced this one
      this.preview = out;
      this.lastTiling = out.tiling;
      this.previewState = { running: false, ms: performance.now() - t0 };
      this.terrainVersion++;
      this.changed(['preview']);
    } catch (e) {
      if (e instanceof Superseded) return;
      this.previewState = { running: false, error: (e as Error).message };
      this.changed(['preview']);
    }
  }

  /** Turn automatic rebuilding on or off, or change how often it may run (saved in this browser). */
  setAutoBuild(on: boolean, every = this.autoBuild.every) {
    this.autoBuild = { on, every: Math.max(5, Math.min(3600, every)) };
    try { localStorage.setItem('tlg.autoBuild', JSON.stringify(this.autoBuild)); } catch { /* storage blocked */ }
    clearTimeout(this.autoTimer); this.autoTimer = undefined;
    this.scheduleAutoBuild();
    this.changed(['build']);
  }

  /** With auto rebuild on, build once the timer runs out if anything changed (not mid-stroke or mid-build). */
  private scheduleAutoBuild() {
    if (!this.autoBuild.on || this.autoTimer !== undefined) return;
    this.autoTimer = window.setTimeout(() => {
      this.autoTimer = undefined;
      if (!this.autoBuild.on || !this.buildStale) return;
      if (this.buildState.running || this.stroke || !this.wasm) { this.scheduleAutoBuild(); return; }
      void this.runBuild();
    }, this.autoBuild.every * 1000);
  }

  async runBuild(onlyTiles?: string[]) {
    const startVersion = this.inputVersion;
    this.buildState = { running: true, msg: 'Starting…', frac: 0 };
    this.changed(['build']);
    const t0 = performance.now();
    try {
      this.build = await this.client.run(this.buildInput(false, onlyTiles), (msg, frac) => { this.buildState = { running: true, msg, frac }; this.changed(['build']); });
      this.preview = this.build;
      this.lastTiling = this.build.tiling;
      this.terrainVersion++;
      this.buildState = { running: false, msg: `Built ${this.build.parts.length} parts in ${((performance.now() - t0) / 1000).toFixed(1)} s`, frac: 1 };
      if (!onlyTiles) this.buildStale = this.inputVersion !== startVersion;
    } catch (e) {
      this.buildState = { running: false, msg: '', frac: 0, error: (e as Error).message };
    }
    this.changed(['build', 'preview']);
    if (this.buildStale) this.scheduleAutoBuild(); // changes arrived while building
  }

  /** Build just the strips either side of the seam between two tiles, for a quick fit print. */
  async runTestFit(a: string, b: string, depth: number, capHeight: number | null) {
    this.buildState = { running: true, msg: `Building test strips for ${a} and ${b}…`, frac: 0 };
    this.changed(['build']);
    const t0 = performance.now();
    try {
      const input = { ...this.buildInput(false), testFit: { a, b, depth, capHeight } };
      this.build = await this.client.run(input, (msg, frac) => { this.buildState = { running: true, msg, frac }; this.changed(['build']); });
      this.buildState = { running: false, msg: `Built test strips in ${((performance.now() - t0) / 1000).toFixed(1)} s`, frac: 1 };
    } catch (e) {
      this.buildState = { running: false, msg: '', frac: 0, error: (e as Error).message };
    }
    this.changed(['build']);
  }

  cancelBuild() { this.client.cancel(); this.buildState = { running: false, msg: 'Cancelled', frac: 0 }; this.changed(['build']); }

  boardSize() { const b = boardBounds(this.board); return { w: b.maxX - b.minX, l: b.maxY - b.minY }; }
}

function loadAutoBuild(): { on: boolean; every: number } {
  try {
    const v = JSON.parse(localStorage.getItem('tlg.autoBuild') ?? 'null');
    if (v && typeof v.on === 'boolean' && typeof v.every === 'number') return v;
  } catch { /* storage blocked or bad value */ }
  return { on: false, every: 30 };
}
