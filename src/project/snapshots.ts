import type { Project } from './types';
import { uid } from '../core';
import { APP_VERSION } from '../version';

/**
 * A saved version of a project. Snapshots are kept outside the Project object so the undo history
 * (which stores the whole project as JSON) doesn't copy them on every edit.
 */
export interface Snapshot {
  id: string;
  name: string;
  createdAt: string;      // ISO date
  appVersion: string;
  /** Saved automatically (e.g. just before a restore), not by the user. */
  auto?: boolean;
  /** Project JSON without guide progress. */
  project: string;
}

export function makeSnapshot(p: Project, name: string, auto = false): Snapshot {
  const { guide: _guide, ...rest } = p;
  return { id: uid('ver'), name, createdAt: new Date().toISOString(), appVersion: APP_VERSION, auto: auto || undefined, project: JSON.stringify(rest) };
}

const count = (xs: string[]) => xs.reduce<Record<string, number>>((a, k) => { a[k] = (a[k] ?? 0) + 1; return a; }, {});

/** Human-readable differences going from `from` to `to` (empty when nothing tracked differs). */
export function compareProjects(from: Project, to: Project): string[] {
  const out: string[] = [];
  const diffCounts = (what: string, a: Record<string, number>, b: Record<string, number>) => {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      const d = (b[k] ?? 0) - (a[k] ?? 0);
      if (d) out.push(`${d > 0 ? '+' : '−'}${Math.abs(d)} ${what} ${k}`);
    }
  };
  diffCounts('×', count(from.layout.pieces.map((x) => x.piece)), count(to.layout.pieces.map((x) => x.piece)));
  diffCounts('area:', count((from.areas ?? []).map((a) => a.kind)), count((to.areas ?? []).map((a) => a.kind)));
  const moved = to.layout.pieces.filter((q) => { const o = from.layout.pieces.find((x) => x.id === q.id); return o && (Math.hypot(o.x - q.x, o.y - q.y) > 0.5 || o.rot !== q.rot); }).length;
  if (moved) out.push(`${moved} track piece(s) moved`);
  const nd = (label: string, a: number, b: number) => { if (a !== b) out.push(`${label}: ${a} → ${b}`); };
  nd('Placed models', from.models.placed.length, to.models.placed.length);
  nd('Tunnels', from.tunnels.length, to.tunnels.length);
  nd('Bridges', from.bridges?.length ?? 0, to.bridges?.length ?? 0);
  const bs = (p: Project) => p.board.mode === 'parametric' ? `${p.board.spec.width} × ${p.board.spec.length} mm` : (p.board.imported?.name ?? 'imported');
  if (bs(from) !== bs(to)) out.push(`Board: ${bs(from)} → ${bs(to)}`);
  if (from.scale !== to.scale) out.push(`Scale: ${from.scale} → ${to.scale}`);
  if (JSON.stringify(from.terrain) !== JSON.stringify(to.terrain)) out.push('Terrain settings or edits differ');
  if (JSON.stringify(from.fit) !== JSON.stringify(to.fit)) out.push('Fit settings differ');
  if (JSON.stringify(from.inventory) !== JSON.stringify(to.inventory)) out.push('Inventory differs');
  if (from.name !== to.name) out.push(`Name: ${from.name} → ${to.name}`);
  return out;
}
