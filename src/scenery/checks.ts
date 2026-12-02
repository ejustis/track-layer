import { Vec2, pointInPolygon, distToSegment, polygonArea } from '../core';
import type { WorldPiece } from '../track/layout';
import { sampleSeg } from '../track/geometry';
import { Area, AreaKind, AREA_KINDS, areaOutline, areaSize, projectOnPolyline, corridor, roadLine, areaPath } from './areas';

export interface AreaIssue { area: string; level: 'bad' | 'warn' | 'info'; text: string }

function segsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

/** True when two simple polygons overlap (an edge crosses, or one sits inside the other). */
export function polygonsOverlap(p: Vec2[], q: Vec2[]): boolean {
  for (let i = 0; i < p.length; i++) for (let j = 0; j < q.length; j++) {
    if (segsCross(p[i], p[(i + 1) % p.length], q[j], q[(j + 1) % q.length])) return true;
  }
  return pointInPolygon(p[0], q) || pointInPolygon(q[0], p);
}

/** Distance from a point to a polygon's boundary, negative inside it. */
function signedDist(p: Vec2, poly: Vec2[]): number {
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) d = Math.min(d, distToSegment(p, poly[i], poly[(i + 1) % poly.length]));
  return pointInPolygon(p, poly) ? -d : d;
}

/**
 * Problems with the planned areas: buildings or water on the track, foliage over it, areas past the
 * board edge, overlapping buildings. Roads crossing the track are level crossings, and water under the
 * track is bridged; both are reported as info.
 */
export function areaIssues(areas: Area[], wps: WorldPiece[], board: Vec2[][], roadbedWidth: number, ratio: number): AreaIssue[] {
  const out: AreaIssue[] = [];
  const track = wps.flatMap((w) => w.paths.flatMap((s) => sampleSeg(s, 4).map((q) => [q.x, q.y] as Vec2)));
  const half = roadbedWidth / 2;
  const [outer, ...holes] = board;
  for (const a of areas) {
    const min = a.shape === 'path' ? 2 : 3;
    if (a.pts.length < min) { out.push({ area: a.id, level: 'warn', text: `${a.name}: needs at least ${min} points` }); continue; }
    const outline = areaOutline(a, ratio);
    // track
    let onTrack = false;
    if (a.shape === 'path') {
      const c = corridor(a, ratio);
      const line = roadLine(a, ratio);
      onTrack = track.some(([x, y]) => { const pr = projectOnPolyline(line, x, y); return pr.beyond < half && Math.abs(pr.lateral) < (pr.lateral >= 0 ? c.left : c.right) + half; });
    } else onTrack = track.some((p) => signedDist(p, outline) < half);
    if (onTrack) {
      if (a.kind === 'road') out.push({ area: a.id, level: 'info', text: `${a.name} crosses the track (level crossing)` });
      else if (a.kind === 'trail') out.push({ area: a.id, level: 'info', text: `${a.name} crosses the track (foot crossing)` });
      else if (a.kind === 'water' || a.kind === 'river') out.push({ area: a.id, level: 'info', text: `${a.name} crosses the track (the track becomes a bridge)` });
      else if (a.kind === 'building') out.push({ area: a.id, level: 'bad', text: `${a.name} overlaps the track` });
      else if (a.kind === 'plateau' || a.kind === 'mesa' || a.kind === 'butte') out.push({ area: a.id, level: 'info', text: `${a.name} stands over the track: it tunnels through where the rock is high enough, and runs in a cutting where it isn't` });
      else out.push({ area: a.id, level: 'warn', text: `${a.name} reaches over the track; keep scenery clear of the trains` });
    }
    // board
    if (outer && outline.some((p) => !pointInPolygon(p, outer) || holes.some((h) => pointInPolygon(p, h)))) {
      out.push({ area: a.id, level: 'warn', text: `${a.name} extends past the board edge` });
    }
  }
  // roads over water get a bridge (worked out in the fit; reported here so the plan says so)
  for (const r of areas.filter((x) => x.shape === 'path' && (x.kind === 'road' || x.kind === 'trail') && x.pts.length >= 2)) {
    // (every few millimetres, so a long straight stretch can't step over a river between its ends)
    const line = densifyLine(roadLine(r, ratio), 4);
    for (const w of areas.filter((x) => (x.kind === 'river' && x.pts.length >= 2) || (x.kind === 'water' && x.pts.length >= 3))) {
      const crosses = w.kind === 'river'
        ? (() => { const wl = roadLine(w, ratio), half = corridor(w, ratio).road / 2; return line.some(([x, y]) => { const pr = projectOnPolyline(wl, x, y); return pr.beyond <= 0 && Math.abs(pr.lateral) <= half; }); })()
        : line.some((p) => pointInPolygon(p, areaPath(w))) || polygonsOverlap(areaOutline(r, ratio), areaPath(w));
      if (crosses) out.push({ area: r.id, level: 'info', text: `${r.name} crosses ${w.name} on a ${r.kind === 'trail' ? 'footbridge' : 'bridge'}` });
    }
  }
  const buildings = areas.filter((a) => a.kind === 'building' && a.pts.length >= 3);
  for (let i = 0; i < buildings.length; i++) for (let j = i + 1; j < buildings.length; j++) {
    if (polygonsOverlap(areaPath(buildings[i]), areaPath(buildings[j]))) out.push({ area: buildings[j].id, level: 'bad', text: `${buildings[i].name} and ${buildings[j].name} overlap` });
  }
  return out;
}

/** Share of the board covered by each kind (0–1), and the board area in mm². Overlaps count twice. */
export function coverage(areas: Area[], board: Vec2[][], ratio: number): { boardArea: number; byKind: Partial<Record<AreaKind, number>>; total: number } {
  const [outer, ...holes] = board;
  const boardArea = outer ? Math.abs(polygonArea(outer)) - holes.reduce((s, h) => s + Math.abs(polygonArea(h)), 0) : 0;
  const byKind: Partial<Record<AreaKind, number>> = {};
  let total = 0;
  for (const a of areas) {
    const f = boardArea ? areaSize(a, ratio) / boardArea : 0;
    byKind[a.kind] = (byKind[a.kind] ?? 0) + f; total += f;
  }
  return { boardArea, byKind, total };
}

export const kindOrder = Object.keys(AREA_KINDS) as AreaKind[];

/** Points along a polyline at most `step` mm apart. */
function densifyLine(line: Vec2[], step: number): Vec2[] {
  const out: Vec2[] = line.length ? [line[0]] : [];
  for (let k = 1; k < line.length; k++) {
    const p = line[k - 1], q = line[k], n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / step));
    for (let i = 1; i <= n; i++) out.push([p[0] + ((q[0] - p[0]) * i) / n, p[1] + ((q[1] - p[1]) * i) / n]);
  }
  return out;
}
