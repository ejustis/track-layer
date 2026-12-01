import type { Vec2 } from '../core';
import type { FitResult, Levels } from '../terrain/fit';
import { HeightGrid, sample } from '../terrain/heightgrid';
import type { Network } from '../track/network';
import { segPoseAt } from '../track/geometry';
import { TrainSettings, vehicles } from './train';

/**
 * Half-width of the space a vehicle sweeps on a curve of radius R, measured from the track centre:
 * the body's middle swings in (the chord between the bogies sits inside the curve) and its ends
 * swing out. L = body length, b = bogie centres, w = body width. On a straight it's w / 2.
 */
export function sweptHalfWidth(R: number, L: number, b: number, w: number): { inner: number; outer: number; need: number } {
  if (!Number.isFinite(R)) return { inner: w / 2, outer: w / 2, need: w / 2 };
  const Rc = Math.sqrt(Math.max(0, R * R - (b / 2) ** 2)); // centre to the chord between the bogies
  const inner = R - Rc + w / 2;
  const outer = Math.sqrt((Rc + w / 2) ** 2 + (L / 2) ** 2) - R;
  return { inner, outer, need: Math.max(inner, outer) };
}

export interface TunnelReport {
  index: number;
  length: number;
  /** Tightest radius in the tunnel (Infinity = all straight). */
  radius: number;
  /** Largest half-width any vehicle needs in the tunnel, and which kind. */
  need: number;
  needBy: 'locomotive' | 'car';
  /** Half-width the bore gives. */
  bore: number;
  fits: boolean;
  tooTall: boolean;
  /** Thinnest roof over the bore (mm) and whether it's under the minimum. */
  roof: number;
  thinRoof: boolean;
}

export interface ClearanceReport {
  tunnels: TunnelReport[];
  /** Tunnel sample points where the locomotive / cars don't fit. */
  tight: { loco: Vec2[]; car: Vec2[] };
  /** Points where the roof is thinner than the minimum. */
  thin: Vec2[];
  /** Smallest clearance margin (fit setting) that fits every vehicle in every tunnel, +0.5 mm. */
  fixMargin: number | null;
  ok: boolean;
}

/** Radius of the piece route nearest a point (Infinity for straights). */
function radiusAt(net: Network, piece: number, x: number, y: number): number {
  let best = Infinity, bd = Infinity;
  for (const e of net.edges) {
    if (e.piece !== piece) continue;
    const L = e.length, n = Math.max(2, Math.ceil(L / 6));
    for (let k = 0; k <= n; k++) {
      const p = segPoseAt(e.seg, (L * k) / n), d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bd) { bd = d; best = e.seg.type === 'arc' ? e.seg.radius : Infinity; }
    }
  }
  return best;
}

/**
 * Check the preview train against every tunnel in a fit: does each vehicle's swept outline fit the
 * bore on the curves inside it, is it low enough for the roof, and is the roof thick enough?
 */
export function checkClearance(net: Network, fit: Pick<FitResult, 'runs' | 'samples'>, grid: HeightGrid, lv: Levels, clearanceHeight: number, roofMin: number, clearanceMargin: number, train: TrainSettings): ClearanceReport {
  const kinds = vehicles(train).slice(0, train.carCount > 0 ? 2 : 1);
  const tight = { loco: [] as Vec2[], car: [] as Vec2[] }, thin: Vec2[] = [];
  let worstOver = 0;
  const portalSkip = 2 * (lv.boreTop - lv.railTop);
  const tunnels = fit.runs.map((run, index): TunnelReport => {
    let radius = Infinity, need = 0, needBy: 'locomotive' | 'car' = 'locomotive', roof = Infinity;
    for (const si of run.samples) {
      const s = fit.samples[si];
      const R = radiusAt(net, s.piece, s.x, s.y);
      radius = Math.min(radius, R);
      for (const v of kinds) {
        const n = sweptHalfWidth(R, v.length, v.bogie, train.width).need;
        if (n > need) { need = n; needBy = v.loco ? 'locomotive' : 'car'; }
        if (n > lv.boreHalfWidth + 1e-6) (v.loco ? tight.loco : tight.car).push([s.x, s.y]);
      }
      // at the mouths the hill slopes down to the portal face, so only check the roof inside
      if (run.portals.some((p) => Math.hypot(p.x - s.x, p.y - s.y) < portalSkip)) continue;
      const r = sample(grid, s.x, s.y) - lv.boreTop - (s.z ?? 0);
      roof = Math.min(roof, r);
      if (r < roofMin - 0.05) thin.push([s.x, s.y]);
    }
    worstOver = Math.max(worstOver, need - lv.boreHalfWidth);
    // the 45° roof starts at the wall top; a body corner `need` from the centre has (bore − need) extra headroom
    const tooTall = train.height > clearanceHeight + Math.max(0, lv.boreHalfWidth - need) + 1e-6;
    return { index, length: run.length, radius, need, needBy, bore: lv.boreHalfWidth, fits: need <= lv.boreHalfWidth + 1e-6, tooTall, roof: Number.isFinite(roof) ? roof : 0, thinRoof: roof < roofMin - 0.05 };
  });
  const fixMargin = worstOver > 0 ? Math.ceil((clearanceMargin + worstOver + 0.5) * 10) / 10 : null;
  return { tunnels, tight, thin, fixMargin, ok: tunnels.every((t) => t.fits && !t.tooTall && !t.thinRoof) };
}

/** True when a point is within `r` mm of any of the points. */
export function near(pts: Vec2[], x: number, y: number, r: number): boolean {
  const r2 = r * r;
  for (const p of pts) if ((p[0] - x) ** 2 + (p[1] - y) ** 2 < r2) return true;
  return false;
}

