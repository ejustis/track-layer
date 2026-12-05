import type { Scale, Inventory } from '../catalog/catalog';
import type { Layout } from '../track/layout';
import type { NoiseParams } from '../terrain/noise';
import type { FitMode } from '../terrain/heightgrid';
import type { FitParams, TunnelObject, BridgeObject } from '../terrain/fit';
import type { Printer } from '../pipeline/tiling';
import type { FilamentSettings } from '../pipeline/filament';
import type { ParametricBoardSpec, Board } from '../board/board';
import type { Vec3 } from '../core';
import type { Area, AreaKind } from '../scenery/areas';
import type { PreviewSettings } from '../sim/train';

export type JointStyle = 'none' | 'pins' | 'puzzle' | 'magnets';
export type FixingStyle = 'glue' | 'screws' | 'pins';

export interface JointSettings {
  style: JointStyle;
  pins: { diameter: number; length: number; spacing: number; clearance: number; printed: boolean };
  puzzle: { size: number; perEdge: number; clearance: number };
  magnets: { diameter: number; thickness: number; spacing: number; clearance: number; skin: number };
}

export interface FixingSettings {
  style: FixingStyle;
  glue: { rimWidth: number };
  screws: { size: string; pilot: number; insert: boolean; insertDiameter: number; insertDepth: number; bossDepth: number; spacing: number; useBoardHoles: boolean };
  pins: { diameter: number; depth: number; clearance: number; spacing: number; useBoardHoles: boolean };
  templatePieces: boolean;
}

export interface LidSettings {
  mode: 'removable' | 'solid';
  margin: number;          // lid extends this far beyond the bore walls
  pinDiameter: number;
  pinClearance: number;
  notch: boolean;
}

export interface PrintSettings {
  minFloor: number;
  wall: number;
  tolerance: number;
  hollow: boolean;
  ribSpacing: number;
  ribThickness: number;
  wireHole: number;        // slot width for wire holes
  labels: boolean;
  portals: boolean;        // export separate portal faces
  cell: number;            // mesh resolution (mm)
  meshTolerance: number;   // max vertical error when simplifying the terrain mesh (0 = no simplification)
}

export interface TerrainSettings {
  source: 'flat' | 'generated' | 'heightmap';
  flatHeight: number;
  noise: NoiseParams;
  /** Colours for the terrain in the views: green country (default) or desert sand and red rock. */
  palette?: 'temperate' | 'desert';
  heightmap?: { asset: string; name: string; width: number; height: number; fit: FitMode; vertical: number; base: number; geo?: { min: number; max: number } };
  editsAsset?: string;     // brush edits stored as a delta grid
  editsLattice?: { cell: number; nx: number; ny: number }; // grid the edits were painted on (origin 0,0)
}

export interface BoardSettings {
  mode: 'parametric' | 'imported';
  spec: ParametricBoardSpec;
  imported?: Board & { name: string };
  shrink: number;          // optional inset of the outline
  trackMargin: number;     // minimum track distance from the edge
}

export type ModelShape = 'box' | 'cylinder' | 'wedge';

export interface PlacedModel {
  id: string;
  name: string;
  asset?: string;          // library mesh asset id, or a built-in shape
  shape?: ModelShape;
  size: Vec3;              // built-in shape size
  pos: Vec3; rot: Vec3; scale: Vec3; // rot in degrees (applied X, Y, then Z)
  mode: 'add' | 'sub';
  extendBase: boolean;
  sink: number;
  separate: boolean;
  clearance: number | null; // null = use global tolerance
  depthLimit: number;       // subtractive: stop this far above the tile floor
  protectTrack: boolean;
  hullFallback: boolean;
  /** Scenery kind it's listed and coloured as (default Other). */
  kind?: AreaKind;
  /** Level the ground under its footprint to its base. */
  flatten?: boolean;
}

export interface LibraryModel { id: string; name: string; asset: string; tris: number; repaired?: string }

export interface SavedMeasure { id: string; a: Vec3; b: Vec3; label?: string; inMap: boolean }

export interface Project {
  /** Schema version (see SCHEMA_VERSION and migrate() in store.ts). */
  version: number;
  name: string;
  scale: Scale;
  inventory: Inventory;
  board: BoardSettings;
  terrain: TerrainSettings;
  layout: Layout;
  tunnels: TunnelObject[];
  /** Placed bridges (track over water becomes a bridge on its own). */
  bridges: BridgeObject[];
  /** Planned scenery areas: buildings, roads, foliage, water… */
  areas: Area[];
  fit: FitParams;
  printer: Printer;
  print: PrintSettings;
  /** The filament, for the estimate of how much the parts take. */
  filament: FilamentSettings;
  joints: JointSettings;
  fixing: FixingSettings;
  lids: LidSettings;
  models: { library: LibraryModel[]; placed: PlacedModel[] };
  measurements: SavedMeasure[];
  exportFormat: '3mf' | 'stl';
  /** Preview tab: the train and how the turnouts are set. */
  preview: PreviewSettings;
  /** Guided setup: the tab the user was on and the tabs whose guide has been shown. */
  guide?: GuideState;
}

export interface GuideState {
  tab: string;
  seen: string[];
  /** Open each tab's guide automatically on its first visit (true for new projects). */
  auto: boolean;
}
