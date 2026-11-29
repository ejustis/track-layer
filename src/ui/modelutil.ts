import type { App } from './state';
import type { PlacedModel, Project } from '../project/types';
import type { Area } from '../scenery/areas';
import type { Vec2, Vec3 } from '../core';
import { unpackMesh } from '../project/store';
import { boundsOf } from '../geometry/mesh';

const boundsCache = new Map<string, { min: number[]; max: number[] }>();

/** Local (unrotated, unscaled) bounds of a model. Built-in shapes are centred in x/y with z from 0. */
export function localBounds(app: App, m: PlacedModel): { min: number[]; max: number[] } | null {
  if (m.shape) return { min: [-m.size[0] / 2, -m.size[1] / 2, 0], max: [m.size[0] / 2, m.size[1] / 2, m.size[2]] };
  if (!m.asset) return null;
  let b = boundsCache.get(m.asset);
  if (!b) { const a = app.assets.get(m.asset); if (!a) return null; b = boundsOf(unpackMesh(a)); boundsCache.set(m.asset, b); }
  return b;
}

/** Rotate a point by the model's X, then Y, then Z rotation (degrees), after scaling. */
export function transformPoint(m: PlacedModel, p: Vec3): Vec3 {
  let [x, y, z] = [p[0] * m.scale[0], p[1] * m.scale[1], p[2] * m.scale[2]];
  const r = m.rot.map((d) => (d * Math.PI) / 180);
  [y, z] = [y * Math.cos(r[0]) - z * Math.sin(r[0]), y * Math.sin(r[0]) + z * Math.cos(r[0])];
  [x, z] = [x * Math.cos(r[1]) + z * Math.sin(r[1]), -x * Math.sin(r[1]) + z * Math.cos(r[1])];
  [x, y] = [x * Math.cos(r[2]) - y * Math.sin(r[2]), x * Math.sin(r[2]) + y * Math.cos(r[2])];
  return [x + m.pos[0], y + m.pos[1], z + m.pos[2] - m.sink];
}

export function worldCorners(app: App, m: PlacedModel): Vec3[] | null {
  const b = localBounds(app, m); if (!b) return null;
  const out: Vec3[] = [];
  for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) out.push(transformPoint(m, [x, y, z]));
  return out;
}

/** Plan-view footprint (convex hull of the rotated bounding box). */
export function modelFootprint(app: App, m: PlacedModel): Vec2[] | null {
  const c = worldCorners(app, m); if (!c) return null;
  return hull(c.map((p) => [p[0], p[1]] as Vec2));
}

export function hull(pts: Vec2[]): Vec2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [], upper: Vec2[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * Models set to level the ground become polygon areas for the terrain fit: their footprint,
 * flattened to the height of the model's base.
 */
export function modelAreas(app: App): Area[] {
  const out: Area[] = [];
  for (const m of app.project.models.placed) {
    if (!m.flatten) continue;
    const fp = modelFootprint(app, m), c = worldCorners(app, m);
    if (!fp || fp.length < 3 || !c) continue;
    out.push({ id: `model:${m.id}`, name: m.name, kind: m.kind ?? 'other', shape: 'polygon', pts: fp, flatten: true, level: Math.min(...c.map((p) => p[2])) });
  }
  return out;
}

/** Drop imported meshes that no placed model uses any more. */
export function pruneLibrary(p: Project) {
  p.models.library = p.models.library.filter((l) => p.models.placed.some((m) => m.asset === l.asset));
}
