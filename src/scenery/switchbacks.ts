import type { Vec2 } from '../core';
import { HeightGrid, sample } from '../terrain/heightgrid';
import { Area, drawnLine, roadWidth, projectOnPolyline, pointAlong, polylineLength, scaleFactor, isTrail, turnRadius, trailMaxHalf } from './areas';
import { roadGrade, waterTest } from './flatten';
import type { BridgeObject } from '../terrain/fit';

/**
 * Switchbacks: re-route a hiking path so it winds up (or down) slopes too steep for it, the way real
 * trails do, instead of going straight at them. Wherever the ground along the drawn line is steeper
 * than the switchback grade, the path leaves the line and traverses the slope at that grade, turning
 * back at hairpins whenever it gets `corridor/2` from the line, until the line is gentle again. Cliffs
 * (steeper than CLIFF) are climbed head-on by paths (no trail traverses a rock face); roads wind up
 * them too, cut into the rock, like the dugways up the mesas of the Colorado Plateau.
 */

/** Default grade a path climbs at on its switchbacks. */
export const SWITCHBACK_GRADE = 0.15;
/** Slopes steeper than this (rise per run, ~56°) are cliffs: no switchbacks across them. */
export const CLIFF = 1.5;

export interface WindResult { pts: Vec2[]; hairpins: number }

/** The grade a road or path climbs at on its switchbacks: a path 15 %, a road a little under its own steepest grade. */
export const switchbackGrade = (a: Area) => (isTrail(a) ? Math.min(SWITCHBACK_GRADE, roadGrade(a)) : 0.9 * roadGrade(a));

/**
 * Wind the drawn line of a road or path up (or down) slopes too steep for it. Turns are limited to the
 * road's turning radius, so a hairpin is a proper bend, not a reversal on the spot.
 *
 * The walk steers in the drawn line's own frame. How steep it is comes from the ground along the drawn
 * line (smoothed over a few millimetres, or a road's turning circle), not from the gradient underfoot:
 * on rough ground that gradient points anywhere, and following it led routes down into hollows and
 * round knolls in closed loops. On a steep stretch each leg heads forward along the line by just enough
 * to climb at the grade (grade / slope) and sideways by the rest, so every leg makes progress; it turns
 * at a hairpin a turning radius short of the corridor's edge (or of the edge of the ground), so the bend
 * stays inside. On gentle ground it heads back to the line.
 */
export function windTrail(g: HeightGrid, a: Area, ratio = 160, grade = switchbackGrade(a), corridorW?: number, calm: [number, number][] = []): WindResult {
  const line = drawnLine(a, ratio), L = polylineLength(line), k = scaleFactor(ratio);
  const width = roadWidth(a, ratio), R = turnRadius(a, ratio), trail = isTrail(a);
  // wide enough that the legs, one above the next, don't overlap, and for the hairpins to turn in
  const W = corridorW ?? Math.max(50 * k, 7 * width, 5 * R);
  const step = Math.max(1, Math.min(2, g.cell));
  const look = 12 * k;
  /** Point on the drawn line at distance s. */
  const at = pointAlong(line);
  // Where the walk is along the line: the nearest point on the stretch of line round where it was (not
  // the whole line: inside a tight bend the nearest point could jump to the line's other arm and turn
  // the walk round), so the station only ever moves smoothly.
  const ptS = new Float64Array(line.length);
  for (let i = 1; i < line.length; i++) ptS[i] = ptS[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  const firstAtOrAfter = (s: number) => { let lo = 0, hi = line.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (ptS[m] >= s) hi = m; else lo = m + 1; } return lo; };
  const reachAlong = W / 2 + 2 * R + look;
  let sTrack = 0;
  const project = (x: number, y: number) => {
    const i0 = Math.max(0, firstAtOrAfter(sTrack - reachAlong) - 1), i1 = Math.min(line.length - 1, firstAtOrAfter(sTrack + reachAlong) + 1);
    const pr = projectOnPolyline(line.slice(i0, i1 + 1), x, y);
    sTrack = pr.s + ptS[i0];
    return { ...pr, s: sTrack };
  };
  // The ground along the drawn line, every step, and its slope (rise per run along the line) read over
  // a few millimetres (a road over its turning circle: rock terraces and ledges smaller than that average out)
  const ge = Math.max(2 * g.cell, trail ? 0.4 * R : R, 3 * k);
  const n = Math.max(2, Math.ceil(L / step) + 1), h = L / (n - 1) || 1;
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) { const p = at(i * h); z[i] = sample(g, p[0], p[1]); }
  const zAt = (i: number) => z[Math.max(0, Math.min(n - 1, i))];
  const slope = new Float64Array(n);
  const e1 = Math.max(1, Math.round((0.5 * ge) / h)), e2 = Math.max(1, Math.round(ge / h));
  for (let i = 0; i < n; i++) slope[i] = ((zAt(i + e1) - zAt(i - e1)) / (2 * e1 * h) + (zAt(i + e2) - zAt(i - e2)) / (2 * e2 * h)) / 2;
  const idx = (s: number) => Math.max(0, Math.min(n - 1, Math.round(s / h)));
  // ...ahead of a point: as far as it takes to swing round onto a traverse, so a road with a wide
  // turning circle starts turning before a short scarp, not halfway up it (the steepest it gets on the
  // way, not the average: a scarp is one steep band, not an even slope)
  const aheadN = Math.max(1, Math.round((look + 1.6 * R) / h));
  const steepest = (s: number) => {
    let v = 0;
    for (let i = idx(s), end = Math.min(n - 1, i + aheadN); i <= end; i++) if (Math.abs(slope[i]) > Math.abs(v)) v = slope[i];
    return v;
  };
  // How far out the legs may go on the inside of a bend: offsets wider than a bend's radius fold over
  // (a point there is beside two parts of the line, and legs from either side of the bend run into each
  // other), so within the corridor's width of any bend the corridor on its inside is held to 0.6 × the
  // tightest radius the line turns on there. (Near a sharp corner the legs keep to its outside, where
  // they fan out.)
  const theta = new Float64Array(n);
  for (let i = 0, prev = 0; i < n; i++) {
    const p = at(Math.max(0, (i - 1) * h)), q = at(Math.min(L, (i + 1) * h)), th = Math.atan2(q[1] - p[1], q[0] - p[0]);
    if (i === 0) { theta[0] = th; prev = th; continue; }
    let dth = th - prev; prev = th;
    dth -= 2 * Math.PI * Math.round(dth / (2 * Math.PI));
    theta[i] = theta[i - 1] + dth;
  }
  const wN = Math.max(1, Math.round(W / 2 / h));
  const inner = (i: number, sd: number) => {
    const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1), dth = theta[i1] - theta[i0];
    return Math.sign(dth) === sd && Math.abs(dth) > 1e-6 ? (0.6 * (i1 - i0) * h) / Math.abs(dth) : Infinity;
  };
  const bendLimit = (s: number, sd: number) => {
    let lim = Infinity;
    for (let i = Math.max(0, idx(s) - wN), end = Math.min(n - 1, idx(s) + wN); i <= end; i++) lim = Math.min(lim, inner(i, sd));
    return lim;
  };
  // how far from p, heading u, to the edge of the ground (switchbacks stay on it)
  const xMax = g.x0 + (g.nx - 1) * g.cell, yMax = g.y0 + (g.ny - 1) * g.cell;
  const toEdge = (p: Vec2, u: Vec2) => Math.min(
    u[0] > 1e-9 ? (xMax - p[0]) / u[0] : u[0] < -1e-9 ? (g.x0 - p[0]) / u[0] : Infinity,
    u[1] > 1e-9 ? (yMax - p[1]) / u[1] : u[1] < -1e-9 ? (g.y0 - p[1]) / u[1] : Infinity);
  // Clearance between legs: the route keeps at least a road width and a little more (but less than a
  // hairpin's own spacing, two turning radii) from where it has already been. Every point laid is
  // indexed; looking a turning radius ahead, if that comes too close to an earlier leg (not the bend
  // just turned) the road steers away from it, the more the closer. Without this, legs either side of
  // a hairpin by a bend in the line, where the line's direction swings round, close into a V.
  const roadW = trail ? 2 * trailMaxHalf(a, ratio) : width;
  const minSep = Math.min(roadW + Math.max(4 * k, 0.25 * roadW), 1.9 * R);
  const recent = Math.PI * R + 2 * minSep;
  const cellB = minSep, laid = new Map<number, number[]>(), laidAt: number[] = [], laidPts: Vec2[] = [];
  const keyOf = (x: number, y: number) => Math.floor(x / cellB) * 73856093 ^ Math.floor(y / cellB) * 19349663;
  const lay = (p: Vec2, t: number) => { const kk = keyOf(p[0], p[1]); let b = laid.get(kk); if (!b) laid.set(kk, (b = [])); b.push(laidPts.length); laidPts.push(p); laidAt.push(t); };
  /** The nearest point laid more than `recent` ago within minSep of q, or null. */
  const nearEarlier = (q: Vec2, now: number): Vec2 | null => {
    let best: Vec2 | null = null, bd = minSep * minSep;
    const cx = Math.floor(q[0] / cellB), cy = Math.floor(q[1] / cellB);
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
      const b = laid.get((cx + ox) * 73856093 ^ (cy + oy) * 19349663);
      if (b) for (const m of b) {
        if (laidAt[m] > now - recent) continue;
        const d2 = (laidPts[m][0] - q[0]) ** 2 + (laidPts[m][1] - q[1]) ** 2;
        if (d2 < bd) { bd = d2; best = laidPts[m]; }
      }
    }
    return best;
  };
  // Calm stretches of the line (a crossing of water, a bridge placed on the road): no legs there, nor
  // in the run-in before one, so the road is back on its line and crosses straight (bridges don't curve).
  const runIn = look + 2 * R + W / 2;
  const isCalm = (t: number) => calm.some(([c0, c1]) => t >= c0 - runIn && t <= c1);
  const out: Vec2[] = [line[0]];
  lay(line[0], 0);
  let P: Vec2 = line[0], side = 1, hairpins = 0, onSwitchback = false, lastTurn = -Infinity, travelled = 0;
  // the current heading, turned towards where it wants to go by at most step / R each step
  let hd: Vec2 | null = null;
  const minLeg = Math.max(2 * width, Math.PI * R + 2 * step);
  const maxSteps = Math.ceil((L * 40) / step) + 1000;
  // A safety net: if the walk ever travels several legs' worth without gaining ground along the line,
  // it climbs straight on (as a path does up a cliff) for a turn's length past the furthest point
  // reached, then winds again.
  const stallAfter = 4 * (W + Math.PI * R) + 20 * look;
  let mark = 0, markAt = 0, headOnTo = -Infinity;
  for (let it = 0; it < maxSteps; it++) {
    const pr = project(P[0], P[1]);
    if (pr.s > mark + step) { mark = pr.s; markAt = travelled; }
    else if (travelled - markAt > stallAfter) { headOnTo = mark + look + 1.6 * R + W / 2; markAt = travelled; }
    const toEnd = Math.hypot(P[0] - line[line.length - 1][0], P[1] - line[line.length - 1][1]);
    if (toEnd < 2 * step || (pr.s >= L - look && !onSwitchback && toEnd < look + 2 * step)) break;
    const Q = at(Math.min(L, pr.s + look));
    let dx = Q[0] - P[0], dy = Q[1] - P[1];
    const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
    const along = steepest(pr.s), mHere = Math.abs(slope[idx(pr.s)]);
    // how steep, for a cliff: here, or where it's steepest on the way if it's gentle here
    const m = mHere < grade ? Math.abs(along) : mHere;
    let d: Vec2 = [dx, dy];
    // (a path climbs a cliff head-on, in steps; a road winds up it too, cut into the rock like a dugway)
    // (no new legs in the last turn's length: the road heads on for its end, as drawn)
    if (Math.abs(along) > grade && (m < CLIFF || !trail) && pr.s >= headOnTo && pr.s < L - look - 2 * R && !isCalm(pr.s)) {
      // the drawn line's direction and its left (where lateral offsets are positive) here
      const T0 = at(Math.max(0, Math.min(L - 1, pr.s))), T1 = at(Math.min(L, Math.max(1, pr.s + 1))), tl = Math.hypot(T1[0] - T0[0], T1[1] - T0[1]) || 1;
      const T: Vec2 = [(T1[0] - T0[0]) / tl, (T1[1] - T0[1]) / tl], N: Vec2 = [-T[1], T[0]];
      // traverse: forward along the line just enough to climb (or descend, as the line does) at the
      // switchback grade over the slope here, sideways for the rest. On gentle ground before the slope
      // that means heading on for it.
      // (but never so little that the legs, one beside the next, overlap: at least a road width and a
      // half between them over a leg across the corridor; steeper ground than that the legs climb steeper)
      const c = Math.min(1, Math.max(grade / Math.max(mHere, 1e-6), Math.min(0.5, (1.5 * width) / W))), sa = Math.sqrt(Math.max(0, 1 - c * c));
      const dir = (sd: number): Vec2 => [T[0] * c + N[0] * sa * sd, T[1] * c + N[1] * sa * sd];
      // where a leg turns on each side: half the corridor out, or a turning radius short of the edge of
      // the ground (the bend carries it on out by about a radius, round through the forward direction)
      // (or less on the inside of a bend)
      const half = (sd: number) => Math.min(W / 2, bendLimit(pr.s, sd), sd * pr.lateral + toEdge(P, [N[0] * sd, N[1] * sd]) - R - 2 * step);
      const hL = half(1), hR = half(-1);
      // too little room either side for a hairpin to turn in: no winding here, it follows the line
      if (hL + hR >= 2 * R) {
        // starting a switchback: set off towards the side with more room for a leg
        if (!onSwitchback) side = hL - pr.lateral >= hR + pr.lateral ? 1 : -1;
        // there, heading out: a hairpin
        if (side * pr.lateral > (side > 0 ? hL : hR) && travelled - lastTurn > minLeg) { side = -side; hairpins++; lastTurn = travelled; }
        d = dir(side);
        onSwitchback = true;
      } else onSwitchback = false;
    } else onSwitchback = false;
    // keep clear of earlier legs: look a turning radius ahead (the road can't turn any quicker), and
    // steer away from the nearest earlier point there, harder the closer it is
    {
      const probe: Vec2 = [P[0] + d[0] * R, P[1] + d[1] * R], hit = nearEarlier(probe, travelled) ?? nearEarlier(P, travelled);
      if (hit) {
        const q = nearEarlier(probe, travelled) ? probe : P;
        let vx = q[0] - hit[0], vy = q[1] - hit[1];
        const vl = Math.hypot(vx, vy);
        if (vl > 1e-9) {
          vx /= vl; vy /= vl;
          const push = 2 * (1 - vl / minSep), dv = d[0] * vx + d[1] * vy;
          // (no heading into it, and a push away)
          let nx = d[0] - Math.min(0, dv) * vx + push * vx, ny = d[1] - Math.min(0, dv) * vy + push * vy;
          const nl = Math.hypot(nx, ny);
          if (nl > 1e-9) { nx /= nl; ny /= nl; d = [nx, ny]; }
        }
      }
    }
    // turn no tighter than the road can
    if (!hd) hd = d;
    else {
      const ang = Math.atan2(hd[0] * d[1] - hd[1] * d[0], hd[0] * d[0] + hd[1] * d[1]), lim = step / R;
      const t = Math.max(-lim, Math.min(lim, ang)), c = Math.cos(t), sn = Math.sin(t);
      hd = [hd[0] * c - hd[1] * sn, hd[0] * sn + hd[1] * c];
    }
    P = [P[0] + hd[0] * step, P[1] + hd[1] * step];
    travelled += step;
    out.push(P);
    lay(P, travelled);
  }
  out.push(line[line.length - 1]);
  return { pts: simplify(out, 0.4 * k), hairpins };
}

/**
 * Stretches of a road's drawn line (distances along it) where it mustn't wind: over water, and inside a
 * bridge placed on it, each grown by room for the bridge's run-up and bearings at either end.
 */
function calmStretches(a: Area, ratio: number, wetAt: ((x: number, y: number) => boolean) | null, placed: BridgeObject[]): [number, number][] {
  if (!wetAt && !placed.length) return [];
  const line = drawnLine(a, ratio), L = polylineLength(line), at = pointAlong(line), k = scaleFactor(ratio);
  const half = isTrail(a) ? trailMaxHalf(a, ratio) : roadWidth(a, ratio) / 2;
  const grow = 2 * half + 40 * k; // (a deck's run-up and bearing, generously)
  const inBridge = (x: number, y: number) => placed.some((b) => {
    const c = Math.cos((b.rot * Math.PI) / 180), s = Math.sin((b.rot * Math.PI) / 180), dx = x - b.x, dy = y - b.y;
    return Math.abs(dx * c + dy * s) <= b.length / 2 && Math.abs(-dx * s + dy * c) <= b.width / 2;
  });
  const out: [number, number][] = [];
  let from = -1;
  for (let t = 0; t <= L + 1e-9; t += 1) {
    const p = at(Math.min(t, L)), q = at(Math.min(L, t + 1)), dx = q[0] - p[0], dy = q[1] - p[1], dl = Math.hypot(dx, dy) || 1;
    const nx = -dy / dl, ny = dx / dl;
    const hit = inBridge(p[0], p[1]) || (!!wetAt && [-half, 0, half].some((o) => wetAt(p[0] + nx * o, p[1] + ny * o)));
    if (hit && from < 0) from = t;
    if ((!hit || t + 1 > L) && from >= 0) {
      const lo = Math.max(0, from - grow), hi = Math.min(L, t + grow), last = out[out.length - 1];
      if (last && lo <= last[1]) last[1] = hi; else out.push([lo, hi]);
      from = -1;
    }
  }
  return out;
}

/** Douglas-Peucker. */
function simplify(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const a = pts[i], b = pts[j], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    let best = -1, bd = tol;
    for (let k = i + 1; k < j; k++) {
      const t = L2 ? Math.max(0, Math.min(1, ((pts[k][0] - a[0]) * dx + (pts[k][1] - a[1]) * dy) / L2)) : 0;
      const d = Math.hypot(pts[k][0] - a[0] - dx * t, pts[k][1] - a[1] - dy * t);
      if (d > bd) { bd = d; best = k; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([i, best], [best, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/** Steepest the ground gets along a polyline, sampled every `step` mm (rise per run). */
export function steepestAlong(g: HeightGrid, pts: Vec2[], step = 2): number {
  let worst = 0, prev: Vec2 | null = null, prevZ = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / step));
    for (let k = 0; k <= n; k++) {
      const p: Vec2 = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n], z = sample(g, p[0], p[1]);
      if (prev) { const d = Math.hypot(p[0] - prev[0], p[1] - prev[1]); if (d > 0.5) { worst = Math.max(worst, Math.abs(z - prevZ) / d); prev = p; prevZ = z; } }
      else { prev = p; prevZ = z; }
    }
  }
  return worst;
}

const routeKeys = new Map<string, string>();
/** Hairpins on each road's or path's current route (by area id), for the panel. */
export const routeHairpins = new Map<string, number>();

/**
 * Work out the wound route of every road and path with switchbacks on whose drawn line, settings or
 * ground (`groundKey`) changed, and clear routes that are switched off. Changes the areas in place;
 * true if any route changed.
 */
export function updateRoutes(areas: Area[], g: HeightGrid, ratio: number, groundKey: string, bridges: BridgeObject[] = []): boolean {
  let changed = false;
  const wetAt = waterTest(areas, ratio);
  const water = JSON.stringify(areas.filter((x) => x.kind === 'river' || (x.kind === 'water' && x.shape === 'polygon')).map((x) => [x.pts, x.handles ?? null, !!x.curve, x.width]));
  for (const a of areas) {
    if (a.shape !== 'path' || a.kind === 'river' || a.pts.length < 2) continue;
    if (!a.switchbacks) {
      if (a.route) { a.route = undefined; changed = true; }
      routeKeys.delete(a.id);
      continue;
    }
    const mine = bridges.filter((b) => b.road === a.id);
    const key = JSON.stringify([a.kind, a.pts, a.handles ?? null, !!a.curve, a.width, a.lanes, a.grade, a.sidewalks, a.sidewalkWidth, ratio, groundKey, water, mine]);
    if (a.route && routeKeys.get(a.id) === key) continue;
    const r = windTrail(g, a, ratio, undefined, undefined, calmStretches(a, ratio, wetAt, mine));
    a.route = r.pts;
    routeKeys.set(a.id, key);
    routeHairpins.set(a.id, r.hairpins);
    changed = true;
  }
  return changed;
}
