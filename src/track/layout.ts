import { Pose, Vec2, angleDiff, dist, pointInRings, distToRings, Polygon, uid } from '../core';
import { Catalog, Inventory, piecesOwned, partsForPiece } from '../catalog/catalog';
import { PathSeg, pieceGeom, applyPose, applyPt, transformSeg, sampleSeg, snapTransform, Transform } from './geometry';

export type SectionMode = 'auto' | 'tunnel' | 'cut' | 'bridge';

export interface PlacedPiece {
  id: string;
  piece: string;           // catalog piece id, e.g. "S248"
  x: number; y: number; rot: number;
  mirror: boolean;         // curves only: flip left/right
  pinned?: boolean;        // kept when the solver fills gaps
  section?: SectionMode;   // per-section tunnel / cut / bridge override
}

export interface Layout { pieces: PlacedPiece[] }

export interface WorldPiece {
  placed: PlacedPiece;
  ends: Pose[];
  paths: PathSeg[];
  wirePoints: { p: Vec2; kind: 'feeder' | 'motor' }[];
}

export const CONNECT_POS_TOL = 1.0; // mm (Unitrack joiners tolerate about this much)
export const CONNECT_ANG_TOL = 1.0;  // deg

export function worldPiece(cat: Catalog, pp: PlacedPiece): WorldPiece {
  const def = cat.pieces[pp.piece];
  if (!def) throw new Error(`Unknown piece ${pp.piece}`);
  const g = pieceGeom(def, pp.mirror, cat.constants.roadbedWidth);
  const t: Transform = { x: pp.x, y: pp.y, rot: pp.rot };
  return {
    placed: pp,
    ends: g.ends.map((e) => applyPose(t, e)),
    paths: g.paths.map((s) => transformSeg(t, s)),
    wirePoints: g.wirePoints.map((w) => ({ p: applyPt(t, w.p), kind: w.kind })),
  };
}

export function worldPieces(cat: Catalog, layout: Layout): WorldPiece[] {
  return layout.pieces.filter((p) => cat.pieces[p.piece]).map((p) => worldPiece(cat, p));
}

export interface EndRef { piece: number; end: number; pose: Pose }

export function endsMatch(a: Pose, b: Pose): boolean {
  return dist([a.x, a.y], [b.x, b.y]) < CONNECT_POS_TOL && angleDiff(a.h, b.h + 180) < CONNECT_ANG_TOL;
}

/** Find connections between pieces and the open ends left over. */
export function connectivity(wps: WorldPiece[]): { links: [EndRef, EndRef][]; open: EndRef[] } {
  const all: EndRef[] = [];
  wps.forEach((w, i) => w.ends.forEach((pose, e) => all.push({ piece: i, end: e, pose })));
  const used = new Set<number>();
  const links: [EndRef, EndRef][] = [];
  for (let i = 0; i < all.length; i++) {
    if (used.has(i)) continue;
    for (let j = i + 1; j < all.length; j++) {
      if (used.has(j) || all[j].piece === all[i].piece) continue;
      if (endsMatch(all[i].pose, all[j].pose)) { links.push([all[i], all[j]]); used.add(i); used.add(j); break; }
    }
  }
  return { links, open: all.filter((_, i) => !used.has(i)) };
}

/** Place a piece so its local end `localEnd` joins the world open end `target`. */
export function placeAt(cat: Catalog, piece: string, target: Pose, localEnd = 0, mirror = false): PlacedPiece {
  const def = cat.pieces[piece];
  const g = pieceGeom(def, mirror, cat.constants.roadbedWidth);
  const t = snapTransform(g.ends[localEnd], target);
  return { id: uid('pc'), piece, x: t.x, y: t.y, rot: t.rot, mirror };
}

/** Find the open end nearest a point (within maxDist). */
export function nearestOpenEnd(wps: WorldPiece[], p: Vec2, maxDist = Infinity): EndRef | null {
  const { open } = connectivity(wps);
  let best: EndRef | null = null, bd = maxDist;
  for (const o of open) {
    const d = dist(p, [o.pose.x, o.pose.y]);
    if (d < bd) { bd = d; best = o; }
  }
  return best;
}

// ---------- checks ----------

export interface CheckResult {
  ok: boolean;
  closed: boolean;
  openEnds: EndRef[];
  gaps: { a: EndRef; b: EndRef; distance: number; angle: number }[];
  overlaps: { a: number; b: number; at: Vec2 }[];
  outside: { piece: number; at: Vec2; clearance: number }[];
  inventory: InventoryReport;
}

export interface InventoryReport {
  rows: { piece: string; used: number; owned: number; short: number; parts: string[] }[];
  exceeded: boolean;
}

export function inventoryReport(cat: Catalog, layout: Layout, inv: Inventory): InventoryReport {
  const owned = piecesOwned(cat, inv);
  const used: Record<string, number> = {};
  for (const p of layout.pieces) used[p.piece] = (used[p.piece] ?? 0) + 1;
  const keys = new Set([...Object.keys(owned), ...Object.keys(used)]);
  const rows = [...keys].sort().map((piece) => {
    const u = used[piece] ?? 0, o = owned[piece] ?? 0;
    return { piece, used: u, owned: o, short: Math.max(0, u - o), parts: partsForPiece(cat, piece) };
  });
  return { rows, exceeded: rows.some((r) => r.short > 0) };
}

/** Centreline samples for each piece (world frame). */
export function centreSamples(wps: WorldPiece[], step = 6): Pose[][] {
  return wps.map((w) => w.paths.flatMap((s) => sampleSeg(s, step)));
}

export function checkLayout(
  cat: Catalog, layout: Layout, inv: Inventory, board: Polygon[] | null, edgeMargin: number,
): CheckResult {
  const wps = worldPieces(cat, layout);
  const { links, open } = connectivity(wps);
  const w = cat.constants.roadbedWidth;

  // Gaps: pair each open end with its nearest other open end.
  const gaps: CheckResult['gaps'] = [];
  const taken = new Set<number>();
  open.forEach((a, i) => {
    if (taken.has(i)) return;
    let bj = -1, bd = Infinity;
    open.forEach((b, j) => {
      if (j === i || taken.has(j)) return;
      const d = dist([a.pose.x, a.pose.y], [b.pose.x, b.pose.y]);
      if (d < bd) { bd = d; bj = j; }
    });
    if (bj >= 0 && bd < 200) {
      taken.add(i); taken.add(bj);
      gaps.push({ a, b: open[bj], distance: bd, angle: angleDiff(a.pose.h, open[bj].pose.h + 180) });
    }
  });

  // Overlaps between pieces that are not joined to each other.
  const adj = new Set<string>();
  for (const [a, b] of links) { adj.add(`${a.piece}:${b.piece}`); adj.add(`${b.piece}:${a.piece}`); }
  const samples = centreSamples(wps, 6);
  const overlaps: CheckResult['overlaps'] = [];
  const minSep = w * 0.9;
  // Tracks leaving a turnout converge by design; near a diverging end only flag a true collision.
  const turnoutExits: Vec2[] = [];
  wps.forEach((wp) => {
    if (cat.pieces[wp.placed.piece]?.kind === 'turnout') turnoutExits.push(...wp.ends.slice(1).map((e) => [e.x, e.y] as Vec2));
  });
  const nearExit = (p: Pose) => turnoutExits.some((e) => Math.hypot(e[0] - p.x, e[1] - p.y) < w * 5);
  for (let i = 0; i < wps.length; i++) {
    for (let j = i + 1; j < wps.length; j++) {
      const joined = adj.has(`${i}:${j}`);
      let found: Vec2 | null = null;
      for (const p of samples[i]) {
        for (const q of samples[j]) {
          const d = Math.hypot(p.x - q.x, p.y - q.y);
          // Pieces that are joined touch at the joint; only flag if they converge away from the joint.
          if (d < minSep) {
            if (joined && nearAnyEnd(wps[i], p, w * 1.2)) continue;
            if (d > w * 0.3 && (nearExit(p) || nearExit(q))) continue;
            found = [p.x, p.y]; break;
          }
        }
        if (found) break;
      }
      if (found) overlaps.push({ a: i, b: j, at: found });
    }
  }

  const outside: CheckResult['outside'] = [];
  if (board) {
    samples.forEach((ss, i) => {
      for (const p of ss) {
        const pt: Vec2 = [p.x, p.y];
        const inside = pointInRings(pt, board);
        const c = inside ? distToRings(pt, board) - w / 2 : -1;
        if (!inside || c < edgeMargin) { outside.push({ piece: i, at: pt, clearance: c }); break; }
      }
    });
  }

  const inventory = inventoryReport(cat, layout, inv);
  const closed = open.length === 0 && wps.length > 0;
  return {
    ok: closed && overlaps.length === 0 && outside.length === 0 && !inventory.exceeded,
    closed, openEnds: open, gaps, overlaps, outside, inventory,
  };
}

function nearAnyEnd(w: WorldPiece, p: Pose, r: number): boolean {
  return w.ends.some((e) => Math.hypot(e.x - p.x, e.y - p.y) < r);
}

/** Bump-free joints: positions of rail joiners (every joined end). */
export function railJoints(wps: WorldPiece[]): Vec2[] {
  const { links } = connectivity(wps);
  return links.map(([a]) => [a.pose.x, a.pose.y] as Vec2);
}
