import type { Vec2 } from '../core';
import { HeightGrid, sample } from '../terrain/heightgrid';
import { Area, drawnLine, roadWidth, projectOnPolyline, polylineLength, scaleFactor, isTrail, turnRadius } from './areas';
import { roadGrade } from './flatten';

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
 */
export function windTrail(g: HeightGrid, a: Area, ratio = 160, grade = switchbackGrade(a), corridorW?: number): WindResult {
  const line = drawnLine(a, ratio), L = polylineLength(line), k = scaleFactor(ratio);
  const width = roadWidth(a, ratio), R = turnRadius(a, ratio), trail = isTrail(a);
  // wide enough that the legs, one above the next, don't overlap, and for the hairpins to turn in
  const W = corridorW ?? Math.max(50 * k, 7 * width, 5 * R);
  const step = Math.max(1, Math.min(2, g.cell));
  const look = 12 * k;
  const ground = (p: Vec2) => sample(g, p[0], p[1]);
  // the slope's direction, over a few millimetres (on rough ground a one-cell gradient points anywhere)
  // (a road reads the slope over its turning circle: rock terraces and ledges smaller than that average out)
  const ge = Math.max(2 * g.cell, trail ? 0.4 * R : R, 3 * k);
  const gradAt = (p: Vec2): Vec2 => {
    let gx = 0, gy = 0;
    for (const e of [ge * 0.5, ge]) {
      gx += (ground([p[0] + e, p[1]]) - ground([p[0] - e, p[1]])) / (2 * e);
      gy += (ground([p[0], p[1] + e]) - ground([p[0], p[1] - e])) / (2 * e);
    }
    return [gx / 2, gy / 2];
  };
  /** Point on the drawn line at distance s. */
  const at = (s: number): Vec2 => {
    let acc = 0;
    for (let i = 1; i < line.length; i++) {
      const p = line[i - 1], q = line[i], d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (acc + d >= s || i === line.length - 1) { const t = Math.max(0, Math.min(1, (s - acc) / (d || 1))); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; }
      acc += d;
    }
    return line[0];
  };
  const out: Vec2[] = [line[0]];
  let P: Vec2 = line[0], side = 1, hairpins = 0, onSwitchback = false, lastTurn = -Infinity, travelled = 0;
  // the current heading, turned towards where it wants to go by at most step / R each step
  let hd: Vec2 | null = null;
  const minLeg = Math.max(2 * width, Math.PI * R + 2 * step);
  const maxSteps = Math.ceil((L * 40) / step) + 1000;
  for (let it = 0; it < maxSteps; it++) {
    const pr = projectOnPolyline(line, P[0], P[1]);
    const toEnd = Math.hypot(P[0] - line[line.length - 1][0], P[1] - line[line.length - 1][1]);
    if (toEnd < 2 * step || (pr.s >= L - look && !onSwitchback && toEnd < look + 2 * step)) break;
    const Q = at(Math.min(L, pr.s + look));
    let dx = Q[0] - P[0], dy = Q[1] - P[1];
    const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
    let gr = gradAt(P), m = Math.hypot(gr[0], gr[1]);
    const mHere = m;
    // Steep or not: the climb from here to the line a turn ahead (as far as it takes to swing round onto
    // a traverse, so a road with a wide turning circle starts turning before a short scarp, not halfway
    // up it), against the distance there. Measured from where the road is, not along the drawn line:
    // off to the side the slope may be somewhere else.
    const Qf = at(Math.min(L, pr.s + look + 1.6 * R)), dQ = Math.hypot(Qf[0] - P[0], Qf[1] - P[1]);
    // (the steepest it gets on the way, not the average: a scarp is one steep band, not an even slope)
    let along = dQ > 1e-6 ? (ground(Qf) - ground(P)) / dQ : 0;
    if (dQ > 1e-6) {
      const ux = (Qf[0] - P[0]) / dQ, uy = (Qf[1] - P[1]) / dQ;
      for (let t = 0; t <= dQ; t += 3) {
        const gq = gradAt([P[0] + ux * t, P[1] + uy * t]), v = gq[0] * ux + gq[1] * uy;
        if (Math.abs(v) > Math.abs(along) && Math.sign(v) === Math.sign(along || v)) along = v;
      }
    }
    // the slope's direction: here, or where it's steepest on the way if it's gentle here
    if (m < grade && dQ > 1e-6) {
      for (let t = 3; t < dQ; t += 3) {
        const q: Vec2 = [P[0] + ((Qf[0] - P[0]) * t) / dQ, P[1] + ((Qf[1] - P[1]) * t) / dQ], gq = gradAt(q), mq = Math.hypot(gq[0], gq[1]);
        if (mq > m) { gr = gq; m = mq; }
      }
    }
    let d: Vec2 = [dx, dy];
    // (a path climbs a cliff head-on, in steps; a road winds up it too, cut into the rock like a dugway)
    if (Math.abs(along) > grade && m > 1e-6 && (m < CLIFF || !trail)) {
      // traverse: climb (or descend, as the line does) at the switchback grade, across the slope
      const up: Vec2 = [gr[0] / m, gr[1] / m], across: Vec2 = [-up[1], up[0]];
      // climb at the grade over the ground actually underfoot: on gentle ground before the slope that
      // means heading for it; on the slope, across it
      const c = Math.min(1, grade / Math.max(mHere, 1e-6)) * Math.sign(along), sa = Math.sqrt(Math.max(0, 1 - c * c));
      const dir = (sd: number): Vec2 => [up[0] * c + across[0] * sa * sd, up[1] * c + across[1] * sa * sd];
      // starting a switchback: set off on the leg that heads along the line rather than back
      if (!onSwitchback) { const f = dir(1); side = f[0] * dx + f[1] * dy >= 0 ? 1 : -1; }
      d = dir(side);
      // at the corridor's edge, still heading outwards: a hairpin
      // (sideways measured against the drawn line's own direction, as its lateral offsets are)
      const T0 = at(Math.max(0, Math.min(L - 1, pr.s))), T1 = at(Math.min(L, Math.max(1, pr.s + 1))), tl = Math.hypot(T1[0] - T0[0], T1[1] - T0[1]) || 1;
      const nL: Vec2 = [-(T1[1] - T0[1]) / tl, (T1[0] - T0[0]) / tl], outwards = Math.sign(d[0] * nL[0] + d[1] * nL[1]) === Math.sign(pr.lateral);
      // ...where it can turn: a hairpin swings round through the uphill direction, so on ground steeper
      // than its turn can climb (2R up the slope against πR of road) it carries on a little further
      // out, up to half again the corridor
      const canTurn = mHere * 2 * R <= grade * Math.PI * R * 1.5 || Math.abs(pr.lateral) > 0.75 * W;
      if (Math.abs(pr.lateral) > W / 2 && outwards && canTurn && travelled - lastTurn > minLeg) {
        side = -side; hairpins++; lastTurn = travelled; d = dir(side);
      }
      onSwitchback = true;
    } else onSwitchback = false;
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
  }
  out.push(line[line.length - 1]);
  return { pts: simplify(out, 0.4 * k), hairpins };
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
export function updateRoutes(areas: Area[], g: HeightGrid, ratio: number, groundKey: string): boolean {
  let changed = false;
  for (const a of areas) {
    if (a.shape !== 'path' || a.kind === 'river' || a.pts.length < 2) continue;
    if (!a.switchbacks) {
      if (a.route) { a.route = undefined; changed = true; }
      routeKeys.delete(a.id);
      continue;
    }
    const key = JSON.stringify([a.kind, a.pts, a.handles ?? null, !!a.curve, a.width, a.lanes, a.grade, a.sidewalks, a.sidewalkWidth, ratio, groundKey]);
    if (a.route && routeKeys.get(a.id) === key) continue;
    const r = windTrail(g, a, ratio);
    a.route = r.pts;
    routeKeys.set(a.id, key);
    routeHairpins.set(a.id, r.hairpins);
    changed = true;
  }
  return changed;
}
