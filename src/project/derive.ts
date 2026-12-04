import type { ManifoldToplevel } from 'manifold-3d';
import type { Project } from './types';
import type { Assets } from './store';
import { unpackFloats } from './store';
import { Board, parametricBoard, insetBoard, boardBounds } from '../board/board';
import { HeightGrid, makeGrid, resampleImage, sample, cloneGrid } from '../terrain/heightgrid';
import { generateTerrain } from '../terrain/noise';
import { time } from '../perf';
import { applyLandforms } from '../scenery/landforms';
import { isLandform } from '../scenery/areas';
import { getCatalog } from '../catalog/catalog';

export function projectBoard(p: Project, wasm?: ManifoldToplevel): Board {
  let b: Board = p.board.mode === 'imported' && p.board.imported ? p.board.imported : parametricBoard(p.board.spec);
  if (p.board.shrink > 0 && wasm) b = insetBoard(wasm, b, p.board.shrink);
  return b;
}

/** Terrain extent: the board's bounding box from the origin. */
function extent(board: Board) {
  const bb = boardBounds(board);
  return { W: Math.max(10, bb.maxX), L: Math.max(10, bb.maxY) };
}

/**
 * Cell size used while editing: the project's cell, or coarser so the longest side has about
 * 500 cells. Full resolution is only used to build tiles.
 */
export function previewCell(p: Project, board: Board): number {
  const { W, L } = extent(board);
  return Math.max(p.print.cell, Math.round((Math.max(W, L) / 500) * 4) / 4);
}

/** Terrain from its source (generated, heightmap or flat) at a given cell size, without brush edits. */
export function baseTerrain(p: Project, assets: Assets, board: Board, cell: number): HeightGrid {
  const { W, L } = extent(board);
  const t = p.terrain;
  return time(`baseTerrain ${cell} mm`, () => {
    if (t.source === 'generated') return generateTerrain(W, L, cell, t.noise);
    if (t.source === 'heightmap' && t.heightmap && assets.get(t.heightmap.asset)) {
      const hm = t.heightmap;
      return resampleImage(unpackFloats(assets.get(hm.asset)!), hm.width, hm.height, W, L, cell, hm.fit, hm.vertical, hm.base);
    }
    return makeGrid(W, L, cell, 0, 0, t.flatHeight);
  });
}

/** Brush edits as a delta grid on the lattice they were painted on (null if none). */
export function editsGrid(p: Project, assets: Assets, board: Board): HeightGrid | null {
  const id = p.terrain.editsAsset;
  const raw = id ? assets.get(id) : undefined;
  if (!raw) return null;
  const h = unpackFloats(raw);
  let lat = p.terrain.editsLattice;
  if (!lat) {
    // older projects painted on the full-resolution grid
    const { W, L } = extent(board);
    const g = makeGrid(W, L, p.print.cell);
    lat = { cell: p.print.cell, nx: g.nx, ny: g.ny };
  }
  if (h.length !== lat.nx * lat.ny) return null;
  return { nx: lat.nx, ny: lat.ny, cell: lat.cell, x0: 0, y0: 0, h };
}

/** Add an edits delta to a terrain grid, resampling it when the lattices differ. */
export function addEdits(base: HeightGrid, edits: HeightGrid | null): HeightGrid {
  if (!edits) return base;
  const g = cloneGrid(base);
  const same = edits.nx === g.nx && edits.ny === g.ny && edits.cell === g.cell && edits.x0 === g.x0 && edits.y0 === g.y0;
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const k = j * g.nx + i;
    const d = same ? edits.h[k] : sample(edits, g.x0 + i * g.cell, g.y0 + j * g.cell);
    g.h[k] = Math.max(0, g.h[k] + d);
  }
  return g;
}

/** Terrain before fitting, with plateaus, mesas and buttes and brush edits, at a given cell size (default: full resolution). */
export function projectTerrain(p: Project, assets: Assets, board: Board, cell = p.print.cell): HeightGrid {
  return addEdits(withLandforms(p, baseTerrain(p, assets, board, cell)), editsGrid(p, assets, board));
}

/** The base terrain with the project's plateaus, mesas and buttes raised on it. */
export function withLandforms(p: Project, base: HeightGrid): HeightGrid {
  return applyLandforms(base, p.areas ?? [], getCatalog(p.scale).ratio);
}

/** What the landforms depend on, to know when the terrain must be rebuilt. */
export const landformKey = (p: Project) => JSON.stringify((p.areas ?? []).filter(isLandform).map((a) => [a.id, a.kind, a.pts, a.handles, a.curve, a.height, a.top, a.cliff, a.strata, a.rough]));
