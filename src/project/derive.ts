import type { ManifoldToplevel } from 'manifold-3d';
import type { Project } from './types';
import type { Assets } from './store';
import { unpackFloats } from './store';
import { Board, parametricBoard, insetBoard, boardBounds } from '../board/board';
import { HeightGrid, makeGrid, resampleImage } from '../terrain/heightgrid';
import { generateTerrain } from '../terrain/noise';
import { withEdits } from '../pipeline/build';

export function projectBoard(p: Project, wasm?: ManifoldToplevel): Board {
  let b: Board = p.board.mode === 'imported' && p.board.imported ? p.board.imported : parametricBoard(p.board.spec);
  if (p.board.shrink > 0 && wasm) b = insetBoard(wasm, b, p.board.shrink);
  return b;
}

/** Terrain before fitting: generated, imported or flat, plus brush edits. */
export function projectTerrain(p: Project, assets: Assets, board: Board): HeightGrid {
  const bb = boardBounds(board);
  const W = Math.max(10, bb.maxX), L = Math.max(10, bb.maxY);
  const cell = p.print.cell;
  let g: HeightGrid;
  const t = p.terrain;
  if (t.source === 'generated') g = generateTerrain(W, L, cell, t.noise);
  else if (t.source === 'heightmap' && t.heightmap && assets.get(t.heightmap.asset)) {
    const hm = t.heightmap;
    g = resampleImage(unpackFloats(assets.get(hm.asset)!), hm.width, hm.height, W, L, cell, hm.fit, hm.vertical, hm.base);
  } else g = makeGrid(W, L, cell, 0, 0, t.flatHeight);
  const edits = t.editsAsset ? assets.get(t.editsAsset) : undefined;
  return withEdits(g, edits ? unpackFloats(edits) : undefined);
}
