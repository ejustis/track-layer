import type { ManifoldToplevel } from 'manifold-3d';
import type { Project } from '../project/types';
import { Assets, autosave, saveLandscape, loadLandscape } from '../project/store';
import { defaultProject } from '../project/defaults';
import { projectBoard, projectTerrain } from '../project/derive';
import type { Board } from '../board/board';
import type { HeightGrid } from '../terrain/heightgrid';
import { getCatalog, Catalog } from '../catalog/catalog';
import type { BuildOutput, BuildInput } from '../pipeline/build';
import { BuildClient } from '../pipeline/client';
import { unpackMesh } from '../project/store';
import type { TriMesh } from '../geometry/mesh';
import { boardBounds } from '../board/board';

export type ChangeKind = 'layout' | 'board' | 'terrain' | 'models' | 'settings' | 'build' | 'selection' | 'preview' | 'project' | 'measure';

export type Selection =
  | { kind: 'piece'; id: string }
  | { kind: 'model'; id: string }
  | { kind: 'tunnel'; id: string }
  | { kind: 'part'; name: string }
  | null;

type Listener = (kinds: Set<ChangeKind>) => void;

export class App {
  project: Project;
  assets: Assets = new Map();
  wasm: ManifoldToplevel | null = null;
  selection: Selection = null;
  preview: BuildOutput | null = null;
  build: BuildOutput | null = null;
  buildState: { running: boolean; msg: string; frac: number; error?: string } = { running: false, msg: '', frac: 0 };
  status = '';
  private listeners: Listener[] = [];
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private boardCache: Board | null = null;
  private terrainCache: HeightGrid | null = null;
  private saveTimer: number | undefined;
  private client = new BuildClient();
  private pending = new Set<ChangeKind>();
  private raf = 0;

  constructor(p?: Project) { this.project = p ?? defaultProject('N'); }

  get cat(): Catalog { return getCatalog(this.project.scale); }

  get board(): Board {
    if (!this.boardCache) this.boardCache = projectBoard(this.project, this.wasm ?? undefined);
    return this.boardCache;
  }

  get terrain(): HeightGrid {
    if (!this.terrainCache) this.terrainCache = projectTerrain(this.project, this.assets, this.board);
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
    for (const k of kinds) {
      if (k === 'board') { this.boardCache = null; this.terrainCache = null; }
      if (k === 'terrain') this.terrainCache = null;
      if (k === 'project') { this.boardCache = null; this.terrainCache = null; this.preview = null; this.build = null; }
      if (['layout', 'board', 'terrain', 'models', 'settings'].includes(k)) {
        // results are stale once inputs change
        if (this.build) { this.build = null; this.pending.add('build'); }
        this.preview = null; this.pending.add('preview');
      }
      this.pending.add(k);
    }
    if (kinds.some((k) => k !== 'selection' && k !== 'build' && k !== 'preview')) this.scheduleSave();
    if (!this.raf) this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const ks = new Set(this.pending); this.pending.clear();
      for (const l of this.listeners) l(ks);
    });
  }

  select(s: Selection) { this.selection = s; this.changed(['selection']); }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }
  undo() {
    const s = this.undoStack.pop(); if (!s) return;
    this.redoStack.push(JSON.stringify(this.project));
    this.project = JSON.parse(s);
    this.changed(['layout', 'models', 'board', 'terrain', 'settings', 'project']);
  }
  redo() {
    const s = this.redoStack.pop(); if (!s) return;
    this.undoStack.push(JSON.stringify(this.project));
    this.project = JSON.parse(s);
    this.changed(['layout', 'models', 'board', 'terrain', 'settings', 'project']);
  }

  setStatus(s: string) { this.status = s; const el = document.getElementById('status'); if (el) el.textContent = s; }

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(async () => {
      await autosave(this.project, this.assets);
      this.setStatus(`Autosaved ${new Date().toLocaleTimeString()}`);
    }, 1500);
  }

  replaceProject(p: Project, assets: Assets) {
    this.project = p; this.assets = assets; this.selection = null;
    this.undoStack = []; this.redoStack = [];
    this.changed(['project', 'layout', 'models', 'board', 'terrain', 'settings', 'build', 'preview']);
  }

  saveFile(): Uint8Array { return saveLandscape(this.project, this.assets); }
  openFile(buf: Uint8Array) { const r = loadLandscape(buf); this.replaceProject(r.project, r.assets); }

  meshes(): Record<string, TriMesh> {
    const out: Record<string, TriMesh> = {};
    for (const m of this.project.models.library) { const a = this.assets.get(m.asset); if (a) out[m.asset] = unpackMesh(a); }
    return out;
  }

  buildInput(previewOnly: boolean, onlyTiles?: string[]): BuildInput {
    const p = this.project;
    const t = this.terrain;
    return {
      scale: p.scale, layout: p.layout, tunnels: p.tunnels, board: this.board.rings, boardHoles: this.board.holes,
      terrain: { ...t, h: new Float32Array(t.h) }, fit: p.fit, printer: p.printer, print: p.print, joints: p.joints,
      fixing: p.fixing, lids: p.lids, models: p.models.placed, meshes: previewOnly ? {} : this.meshes(), previewOnly, onlyTiles,
    };
  }

  async runPreview() {
    this.buildState = { running: true, msg: 'Fitting terrain…', frac: 0 };
    this.changed(['build']);
    try {
      const input = this.buildInput(true);
      input.models = []; // models don't affect the fit preview
      this.preview = await this.client.run(input, (msg, frac) => { this.buildState = { running: true, msg, frac }; this.changed(['build']); });
      this.buildState = { running: false, msg: 'Preview ready', frac: 1 };
    } catch (e) {
      this.buildState = { running: false, msg: '', frac: 0, error: (e as Error).message };
    }
    this.changed(['preview', 'build']);
  }

  async runBuild(onlyTiles?: string[]) {
    this.buildState = { running: true, msg: 'Starting…', frac: 0 };
    this.changed(['build']);
    const t0 = performance.now();
    try {
      if (!onlyTiles && !this.preview) await this.runPreview();
      this.buildState = { running: true, msg: 'Starting…', frac: 0 };
      const ids = this.preview?.tiling.tiles.map((t) => t.id);
      this.build = await this.client.run(this.buildInput(false, onlyTiles), (msg, frac) => { this.buildState = { running: true, msg, frac }; this.changed(['build']); }, ids);
      this.preview = this.build;
      this.buildState = { running: false, msg: `Built ${this.build.parts.length} parts in ${((performance.now() - t0) / 1000).toFixed(1)} s`, frac: 1 };
    } catch (e) {
      this.buildState = { running: false, msg: '', frac: 0, error: (e as Error).message };
    }
    this.changed(['build', 'preview']);
  }

  cancelBuild() { this.client.cancel(); this.buildState = { running: false, msg: 'Cancelled', frac: 0 }; this.changed(['build']); }

  boardSize() { const b = boardBounds(this.board); return { w: b.maxX - b.minX, l: b.maxY - b.minY }; }
}
