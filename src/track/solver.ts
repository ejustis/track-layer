import { Pose, Polygon, bbox, DEG, angleDiff, dist, normAngle } from '../core';
import { Catalog, Inventory, piecesOwned, CurveDef, StraightDef, TurnoutDef, CrossingDef } from '../catalog/catalog';
import { PlacedPiece, Layout, placeAt, worldPiece, checkLayout, CONNECT_POS_TOL, CONNECT_ANG_TOL, connectivity, worldPieces } from './layout';

export type Template = 'oval' | 'oval-siding' | 'dogbone' | 'figure8';

export interface Move { piece: string; mirror: boolean }

export interface Candidate {
  template: Template | 'fill';
  description: string;
  layout: Layout;
  score: number;
  closureError: number;
}

type Counts = Record<string, number>;

function sub(a: Counts, b: Counts): Counts {
  const o: Counts = { ...a };
  for (const [k, v] of Object.entries(b)) o[k] = (o[k] ?? 0) - v;
  return o;
}

function countMoves(moves: Move[]): Counts {
  const c: Counts = {};
  for (const m of moves) c[m.piece] = (c[m.piece] ?? 0) + 1;
  return c;
}

function fits(owned: Counts, need: Counts): boolean {
  return Object.entries(need).every(([k, v]) => (owned[k] ?? 0) >= v);
}

/** Lay pieces one after another starting from a travel pose. Returns pieces and the exit pose. */
export function buildChain(cat: Catalog, start: Pose, moves: Move[]): { pieces: PlacedPiece[]; end: Pose } {
  const pieces: PlacedPiece[] = [];
  let cur = start;
  for (const m of moves) {
    const pp = placeAt(cat, m.piece, cur, 0, m.mirror);
    pieces.push(pp);
    const wp = worldPiece(cat, pp);
    cur = wp.ends[1];
  }
  return { pieces, end: cur };
}

/** Pose after following moves (no placement objects; fast). */
function advance(cat: Catalog, p: Pose, m: Move): Pose {
  const def = cat.pieces[m.piece];
  if (def.kind === 'straight') {
    return { x: p.x + def.length * Math.cos(p.h * DEG), y: p.y + def.length * Math.sin(p.h * DEG), h: p.h };
  }
  const c = def as CurveDef;
  const a = c.angle * (m.mirror ? -1 : 1);
  const s = Math.sign(a);
  const cx = p.x - s * c.radius * Math.sin(p.h * DEG), cy = p.y + s * c.radius * Math.cos(p.h * DEG);
  const h1 = p.h + a;
  return { x: cx + s * c.radius * Math.sin(h1 * DEG), y: cy - s * c.radius * Math.cos(h1 * DEG), h: normAngle(h1) };
}

/** Enumerate multisets of straights (from `avail`) and group them by total length (rounded to 0.5mm). */
function straightCombos(cat: Catalog, avail: Counts, maxPieces = 8, maxLen = 3000): Map<number, Counts[]> {
  const types = Object.keys(avail).filter((k) => cat.pieces[k]?.kind === 'straight' && !(cat.pieces[k] as StraightDef).bumper && avail[k] > 0);
  const out = new Map<number, Counts[]>();
  const cur: Counts = {};
  const rec = (i: number, len: number, n: number) => {
    if (i === types.length) {
      const key = Math.round(len * 2) / 2;
      const list = out.get(key) ?? [];
      if (list.length < 12) list.push({ ...cur });
      out.set(key, list);
      return;
    }
    const t = types[i], L = (cat.pieces[t] as StraightDef).length;
    for (let k = 0; k <= avail[t] && n + k <= maxPieces && len + k * L <= maxLen; k++) {
      if (k) cur[t] = k; else delete cur[t];
      rec(i + 1, len + k * L, n + k);
    }
    delete cur[t];
  };
  rec(0, 0, 0);
  return out;
}

function countsToMoves(c: Counts): Move[] {
  const out: Move[] = [];
  // Feeders go in the middle of a side so the wire hole is away from curves.
  const keys = Object.keys(c).sort();
  for (const k of keys) for (let i = 0; i < c[k]; i++) out.push({ piece: k, mirror: false });
  return out;
}

function curveTypes(cat: Catalog, owned: Counts): string[] {
  return Object.keys(owned).filter((k) => cat.pieces[k]?.kind === 'curve' && owned[k] > 0);
}

function centreLayout(cat: Catalog, pieces: PlacedPiece[], board: Polygon[]): PlacedPiece[] {
  const pts: [number, number][] = [];
  for (const p of pieces) for (const e of worldPiece(cat, p).ends) pts.push([e.x, e.y]);
  const lb = bbox(pts), bb = bbox(board.flat());
  const dx = (bb.minX + bb.maxX) / 2 - (lb.minX + lb.maxX) / 2;
  const dy = (bb.minY + bb.maxY) / 2 - (lb.minY + lb.maxY) / 2;
  return pieces.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
}

function closureError(cat: Catalog, pieces: PlacedPiece[]): number {
  const { open } = connectivity(pieces.map((p) => worldPiece(cat, p)));
  if (open.length === 0) return 0;
  let e = 0;
  for (let i = 0; i + 1 < open.length; i += 2) e = Math.max(e, dist([open[i].pose.x, open[i].pose.y], [open[i + 1].pose.x, open[i + 1].pose.y]));
  return open.length % 2 ? Infinity : e;
}

function evaluate(
  cat: Catalog, template: Template | 'fill', description: string, pieces: PlacedPiece[], inv: Inventory,
  board: Polygon[], margin: number, bonus = 0,
): Candidate | null {
  for (const rotDeg of [0, 90]) {
    let ps = pieces;
    if (rotDeg) {
      ps = pieces.map((p) => {
        const c = Math.cos(rotDeg * DEG), s = Math.sin(rotDeg * DEG);
        return { ...p, x: p.x * c - p.y * s, y: p.x * s + p.y * c, rot: normAngle(p.rot + rotDeg) };
      });
    }
    ps = centreLayout(cat, ps, board);
    const layout = { pieces: ps };
    const chk = checkLayout(cat, layout, inv, board, margin);
    if (chk.closed && chk.outside.length === 0 && chk.overlaps.length === 0 && !chk.inventory.exceeded) {
      const pts = ps.map((p) => [p.x, p.y] as [number, number]);
      const lb = bbox(pts), bb = bbox(board.flat());
      const fill = ((lb.maxX - lb.minX) * (lb.maxY - lb.minY)) / ((bb.maxX - bb.minX) * (bb.maxY - bb.minY));
      return { template, description, layout, score: fill * 100 + bonus, closureError: closureError(cat, ps) };
    }
  }
  return null;
}

// ---------------- templates ----------------

function ovalMoves(cat: Catalog, curve: string, sideA: Counts, sideB: Counts): Move[] {
  const n = Math.round(180 / (cat.pieces[curve] as CurveDef).angle);
  const arc = Array.from({ length: n }, () => ({ piece: curve, mirror: false }));
  return [...countsToMoves(sideA), ...arc, ...countsToMoves(sideB), ...arc];
}

export function ovalCandidates(cat: Catalog, inv: Inventory, board: Polygon[], margin: number, limit = 6): Candidate[] {
  const owned = piecesOwned(cat, inv);
  const out: Candidate[] = [];
  for (const curve of curveTypes(cat, owned)) {
    const def = cat.pieces[curve] as CurveDef;
    const n = 180 / def.angle;
    if (Math.abs(n - Math.round(n)) > 1e-6 || owned[curve] < 2 * n) continue;
    const rest = sub(owned, { [curve]: 2 * Math.round(n) });
    const combos = straightCombos(cat, rest, 8);
    const lens = [...combos.keys()].sort((a, b) => b - a);
    let tried = 0;
    for (const L of lens) {
      if (tried > 40) break;
      for (const A of combos.get(L)!) {
        const restB = sub(rest, A);
        const B = (combos.get(L) ?? []).find((b) => fits(restB, b));
        if (!B) continue;
        tried++;
        const { pieces } = buildChain(cat, { x: 0, y: 0, h: 0 }, ovalMoves(cat, curve, A, B));
        const hasFeeder = pieces.some((p) => (cat.pieces[p.piece] as StraightDef).feeder);
        const c = evaluate(cat, 'oval', `Oval: R${def.radius}, sides ${L}mm`, pieces, inv, board, margin,
          def.radius / 20 + (hasFeeder ? 5 : 0));
        if (c) { out.push(c); break; }
      }
    }
  }
  return dedupe(out).slice(0, limit);
}

function turnoutPairs(cat: Catalog, owned: Counts): [string, string][] {
  const ts = Object.keys(owned).filter((k) => cat.pieces[k]?.kind === 'turnout' && owned[k] > 0);
  const out: [string, string][] = [];
  for (const l of ts) {
    const L = cat.pieces[l] as TurnoutDef;
    if (L.hand !== 'L') continue;
    for (const r of ts) {
      const R = cat.pieces[r] as TurnoutDef;
      if (R.hand === 'R' && R.divRadius === L.divRadius && R.length === L.length) out.push([l, r]);
    }
  }
  return out;
}

export function ovalSidingCandidates(cat: Catalog, inv: Inventory, board: Polygon[], margin: number, limit = 4): Candidate[] {
  const owned = piecesOwned(cat, inv);
  const out: Candidate[] = [];
  for (const [tl, tr] of turnoutPairs(cat, owned)) {
    const T = cat.pieces[tl] as TurnoutDef;
    for (const curve of curveTypes(cat, owned)) {
      const cdef = cat.pieces[curve] as CurveDef;
      const n = Math.round(180 / cdef.angle);
      if (Math.abs(180 / cdef.angle - n) > 1e-6 || owned[curve] < 2 * n) continue;
      const rest0 = sub(owned, { [curve]: 2 * n, [tl]: 1, [tr]: 1 });
      const combos = straightCombos(cat, rest0, 6);
      const lens = [...combos.keys()].sort((a, b) => b - a);
      let found = 0;
      for (const mainL of lens) {
        if (found || mainL < 60) continue;
        for (const mid of combos.get(mainL)!.slice(0, 3)) {
          // Main side: T1 (L) -> mid straights -> T2 (R, entered from its straight end).
          const t1 = placeAt(cat, tl, { x: 0, y: 0, h: 0 }, 0);
          const w1 = worldPiece(cat, t1);
          const midChain = buildChain(cat, w1.ends[1], countsToMoves(mid));
          const t2 = placeAt(cat, tr, midChain.end, 1);
          const w2 = worldPiece(cat, t2);
          const rest1 = sub(rest0, mid);
          // Siding: fill from T1's diverging end to T2's diverging end.
          const sid = fillGap(cat, w1.ends[2], w2.ends[2], rest1, 7, 60000);
          if (!sid.length) continue;
          const sidMoves = sid[0];
          const sidChain = buildChain(cat, w1.ends[2], sidMoves);
          const rest2 = sub(rest1, countMoves(sidMoves));
          // Main length along the turnout side is T.length + mainL + T.length; the other side must match.
          const sideLen = 2 * T.length + mainL;
          const other = (combos.get(Math.round(sideLen * 2) / 2) ?? []).find((b) => fits(rest2, b))
            ?? [...straightCombos(cat, rest2, 8).entries()].find(([k]) => Math.abs(k - sideLen) < 0.6)?.[1][0];
          if (!other) continue;
          const arc = Array.from({ length: n }, () => ({ piece: curve, mirror: false }));
          const loopRest = buildChain(cat, w2.ends[0], [...arc, ...countsToMoves(other), ...arc]);
          const pieces = [t1, ...midChain.pieces, t2, ...sidChain.pieces, ...loopRest.pieces];
          const c = evaluate(cat, 'oval-siding', `Oval with passing siding: R${cdef.radius}, ${tl}/${tr}`, pieces, inv, board, margin, 10);
          if (c) { out.push(c); found++; break; }
        }
      }
    }
  }
  return dedupe(out).slice(0, limit);
}

export function figure8Candidates(cat: Catalog, inv: Inventory, board: Polygon[], margin: number, limit = 4): Candidate[] {
  const owned = piecesOwned(cat, inv);
  const out: Candidate[] = [];
  const crossings = Object.keys(owned).filter((k) => cat.pieces[k]?.kind === 'crossing' && (cat.pieces[k] as CrossingDef).angle === 90);
  for (const x of crossings) {
    const X = cat.pieces[x] as CrossingDef;
    for (const curve of curveTypes(cat, owned)) {
      const cdef = cat.pieces[curve] as CurveDef;
      const n = Math.round(270 / cdef.angle);
      if (Math.abs(270 / cdef.angle - n) > 1e-6 || owned[curve] < 2 * n) continue;
      // Each arm (crossing half + straights) must equal the curve radius for a symmetric 270° loop.
      const need = cdef.radius - X.length / 2;
      const rest = sub(owned, { [curve]: 2 * n, [x]: 1 });
      const combos = straightCombos(cat, rest, 4, need + 5);
      const best = [...combos.entries()].filter(([k]) => Math.abs(k - need) <= 1.0).sort((a, b) => Math.abs(a[0] - need) - Math.abs(b[0] - need))[0];
      if (!best && Math.abs(need) > 1.0) continue;
      const arm = best ? best[1][0] : {};
      const armCounts: Counts = {};
      for (const [k, v] of Object.entries(arm)) armCounts[k] = v * 4;
      if (!fits(rest, armCounts)) continue;
      const xp = placeAt(cat, x, { x: 0, y: 0, h: 225 }, 0); // crossing rotated so its routes run at ±45°
      const wx = worldPiece(cat, xp);
      const arcR = Array.from({ length: n }, () => ({ piece: curve, mirror: true }));
      const armMoves = countsToMoves(arm);
      // ends: 0 and 1 are one route, 2 and 3 the other.
      const loopA = buildChain(cat, wx.ends[1], [...armMoves, ...arcR, ...armMoves]);
      const loopB = buildChain(cat, wx.ends[0], [...armMoves, ...arcR, ...armMoves]);
      const pieces = [xp, ...loopA.pieces, ...loopB.pieces];
      const c = evaluate(cat, 'figure8', `Figure-8 at grade: R${cdef.radius} with ${x}`, pieces, inv, board, margin, 5);
      if (c) out.push(c);
    }
  }
  return dedupe(out).slice(0, limit);
}

export function dogboneCandidates(cat: Catalog, inv: Inventory, board: Polygon[], margin: number, limit = 3): Candidate[] {
  const owned = piecesOwned(cat, inv);
  const out: Candidate[] = [];
  const d = cat.constants.trackSpacing;
  const combos = straightCombos(cat, owned, 6);
  const lens = [...combos.keys()].filter((l) => l > 0).sort((a, b) => b - a);
  for (const L of lens.slice(0, 15)) {
    if (out.length >= limit) break;
    for (const A of combos.get(L)!.slice(0, 2)) {
      const restA = sub(owned, A);
      const B = (combos.get(L) ?? []).find((b) => fits(restA, b));
      if (!B) continue;
      const rest = sub(restA, B);
      // Upper track runs +x at y = d/2, lower runs -x at y = -d/2.
      const up = buildChain(cat, { x: 0, y: d / 2, h: 0 }, countsToMoves(A));
      const lo = buildChain(cat, { x: L, y: -d / 2, h: 180 }, countsToMoves(B));
      // Bulb at the +x end: from up.end to lo start (an open end facing +x at (L, -d/2)).
      const right = fillGap(cat, up.end, { x: L, y: -d / 2, h: 0 }, rest, 10, 150000, true);
      for (const r of right.slice(0, 3)) {
        const rest2 = sub(rest, countMoves(r));
        const left = fillGap(cat, lo.end, { x: 0, y: d / 2, h: 180 }, rest2, 10, 150000, true);
        if (!left.length) continue;
        const pieces = [...up.pieces, ...buildChain(cat, up.end, r).pieces, ...lo.pieces, ...buildChain(cat, lo.end, left[0]).pieces];
        const c = evaluate(cat, 'dogbone', `Dogbone: ${L}mm parallel run`, pieces, inv, board, margin, 3);
        if (c) { out.push(c); break; }
      }
      if (out.length) break;
    }
  }
  return dedupe(out).slice(0, limit);
}

function dedupe(c: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  return c.sort((a, b) => b.score - a.score).filter((x) => {
    if (seen.has(x.description)) return false;
    seen.add(x.description);
    return true;
  });
}

export function autoLoop(cat: Catalog, template: Template, inv: Inventory, board: Polygon[], margin: number): Candidate[] {
  switch (template) {
    case 'oval': return ovalCandidates(cat, inv, board, margin);
    case 'oval-siding': return ovalSidingCandidates(cat, inv, board, margin);
    case 'figure8': return figure8Candidates(cat, inv, board, margin);
    case 'dogbone': return dogboneCandidates(cat, inv, board, margin);
  }
}

// ---------------- gap filler ----------------

/**
 * Search for a sequence of straights and curves from `start` (an open end; its heading is the
 * direction of travel) to `target` (an open end to join). Iterative deepening DFS with
 * visited-state pruning. Returns up to 5 solutions, shortest first.
 * `bulb` allows the path to swing wide (needed for reversing loops).
 */
export function fillGap(
  cat: Catalog, start: Pose, target: Pose, avail: Counts, maxDepth = 8, nodeLimit = 100000, bulb = false,
): Move[][] {
  const goalH = normAngle(target.h + 180);
  const types = Object.keys(avail).filter((k) => avail[k] > 0 && (cat.pieces[k]?.kind === 'straight' || cat.pieces[k]?.kind === 'curve')
    && !(cat.pieces[k] as StraightDef).bumper);
  const moves: Move[] = [];
  for (const t of types) {
    moves.push({ piece: t, mirror: false });
    if (cat.pieces[t].kind === 'curve') moves.push({ piece: t, mirror: true });
  }
  const chord = (m: Move) => {
    const d = cat.pieces[m.piece];
    return d.kind === 'straight' ? d.length : 2 * (d as CurveDef).radius * Math.sin(((d as CurveDef).angle * DEG) / 2);
  };
  const maxChord = Math.max(0, ...moves.map(chord));
  const solutions: Move[][] = [];
  let nodes = 0;
  const left: Counts = { ...avail };
  const seq: Move[] = [];
  const startD = dist([start.x, start.y], [target.x, target.y]);

  for (let depth = 1; depth <= maxDepth && solutions.length === 0 && nodes < nodeLimit; depth++) {
    const visited = new Set<string>();
    const dfs = (p: Pose, rem: number, lastStraightIdx: number) => {
      if (nodes++ > nodeLimit || solutions.length >= 5) return;
      const d = dist([p.x, p.y], [target.x, target.y]);
      if (rem === 0) {
        if (d < CONNECT_POS_TOL && angleDiff(p.h, goalH) < CONNECT_ANG_TOL) solutions.push([...seq]);
        return;
      }
      if (d > rem * maxChord + CONNECT_POS_TOL) return;
      if (!bulb && d > startD + maxChord * 2) return;
      const key = `${Math.round(p.x / 1.5)},${Math.round(p.y / 1.5)},${Math.round(p.h / 2)},${rem}`;
      if (visited.has(key)) return;
      visited.add(key);
      moves.forEach((m, i) => {
        if ((left[m.piece] ?? 0) <= 0) return;
        const isStraight = cat.pieces[m.piece].kind === 'straight';
        if (isStraight && i < lastStraightIdx) return; // consecutive straights commute
        left[m.piece]--;
        seq.push(m);
        dfs(advance(cat, p, m), rem - 1, isStraight ? i : -1);
        seq.pop();
        left[m.piece]++;
      });
    };
    dfs(start, depth, -1);
  }
  return solutions;
}

/** Hybrid: keep pinned pieces, drop the rest, then fill between pairs of open ends. */
export function hybridFill(cat: Catalog, layout: Layout, inv: Inventory, maxDepth = 8): { layout: Layout; filled: number; unfilled: number } {
  const kept = layout.pieces.filter((p) => p.pinned);
  const owned = piecesOwned(cat, inv);
  let avail = sub(owned, countMoves(kept.map((p) => ({ piece: p.piece, mirror: false }))));
  const pieces = [...kept];
  let filled = 0, unfilled = 0;
  const { open } = connectivity(worldPieces(cat, { pieces }));
  const done = new Set<number>();
  for (let i = 0; i < open.length; i++) {
    if (done.has(i)) continue;
    // nearest partner
    let bj = -1, bd = Infinity;
    for (let j = 0; j < open.length; j++) {
      if (j === i || done.has(j) || open[j].piece === open[i].piece) continue;
      const d = dist([open[i].pose.x, open[i].pose.y], [open[j].pose.x, open[j].pose.y]);
      if (d < bd) { bd = d; bj = j; }
    }
    if (bj < 0) { unfilled++; continue; }
    done.add(i); done.add(bj);
    const sol = fillGap(cat, open[i].pose, open[bj].pose, avail, maxDepth, 200000, true);
    if (!sol.length) { unfilled++; continue; }
    const chain = buildChain(cat, open[i].pose, sol[0]);
    pieces.push(...chain.pieces);
    avail = sub(avail, countMoves(sol[0]));
    filled++;
  }
  return { layout: { pieces }, filled, unfilled };
}
