import { Vec2, pointInPolygon, insideRow } from '../core';
import { HeightGrid, cloneGrid, groundDetail } from '../terrain/heightgrid';
import { distanceField } from '../terrain/distance';
import { makeNoise2 } from '../terrain/noise';
import { Area, areaPath, isLandform, scaleFactor } from './areas';

/**
 * Plateaus, mesas and buttes: raised ground with a flat top, cliffs and a talus slope below them.
 * They're part of the terrain itself (applied to the base terrain before brush edits, the track fit
 * and the scenery), so the track tunnels through them, roads climb them and models stand on them.
 *
 * Seen from the top edge outwards: a sheer cliff for the cliff share of the height (with rock strata as
 * narrow ledges), then a talus slope at the angle loose rock rests at, down to the ground around it,
 * blended in with a smooth maximum so its foot has no crease. The rim wanders a little from the drawn
 * outline, so it reads as eroded rock rather than a cut-out.
 */

export type LandformKind = 'plateau' | 'mesa' | 'butte';

export interface LandformStyle {
  /** Default height above the ground around it (N scale, mm). */
  height: number;
  /** Default share of the height that's cliff. */
  cliff: number;
  /** Cliff and talus angles (degrees). */
  cliffAngle: number; talusAngle: number;
  /** Rock strata: band height (N, mm); ledge width as a share of the band. */
  band: number; ledge: number;
  /** Default ragged rim (N, mm), and the size of its wobbles. */
  rough: number; roughScale: number;
}

export const LANDFORMS: Record<LandformKind, LandformStyle> = {
  // broad and high, an escarpment: a short cliff over a long slope
  plateau: { height: 30, cliff: 0.35, cliffAngle: 62, talusAngle: 26, band: 6, ledge: 0.5, rough: 6, roughScale: 30 },
  // a flat table wider than it is tall: tall cliffs on a talus apron
  mesa: { height: 45, cliff: 0.6, cliffAngle: 78, talusAngle: 33, band: 4, ledge: 0.35, rough: 4, roughScale: 18 },
  // a small tower, taller than it is wide: sheer almost to its foot
  butte: { height: 65, cliff: 0.72, cliffAngle: 83, talusAngle: 36, band: 4, ledge: 0.3, rough: 2.5, roughScale: 12 },
};

/** The landform settings of an area, with the kind's defaults (scaled) filled in. */
export function landformOf(a: Area, ratio = 160) {
  const st = LANDFORMS[a.kind as LandformKind] ?? LANDFORMS.mesa, k = scaleFactor(ratio);
  return {
    style: st,
    height: Math.max(1, a.height ?? Math.round(st.height * k)),
    top: a.top,
    cliff: Math.max(0, Math.min(1, a.cliff ?? st.cliff)),
    strata: a.strata !== false,
    rough: Math.max(0, a.rough ?? Math.round(st.rough * k * 10) / 10),
    k,
  };
}

const seedOf = (s: string) => Array.from(s).reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) | 0, 17);

/**
 * How far below the top the flank is at horizontal distance u (≥ 0) beyond the rim: the cliff (with
 * strata ledges) down to `hc`, then the talus slope.
 */
export function flankDrop(u: number, hc: number, tanC: number, tanT: number, band: number, ledge: number): number {
  if (u <= 0) return 0;
  const strata = band > 0 && ledge > 0 && hc > band * 1.5;
  let uc: number; // where the cliff ends
  let d: number;
  if (strata) {
    const rise = band / tanC, period = rise + ledge;
    const nb = Math.ceil(hc / band);
    uc = (nb - 1) * period + (hc - (nb - 1) * band) / tanC;
    if (u < uc) {
      const m = Math.floor(u / period), f = u - m * period;
      d = Math.min(hc, m * band + Math.min(f, rise) * tanC);
      return d;
    }
  } else {
    uc = hc / tanC;
    if (u < uc) return u * tanC;
  }
  return hc + (u - uc) * tanT;
}

/** Height around a closed polygon's rim, just outside it: the median of the ground there. */
function rimGround(g: HeightGrid, poly: Vec2[], out: number): number {
  const v: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1e-9) continue;
    const nx = (b[1] - a[1]) / L, ny = -(b[0] - a[0]) / L; // either side: take both, the median sorts it out
    const n = Math.max(1, Math.ceil(L / 4));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      for (const s of [1, -1]) {
        const qx = x + nx * out * s, qy = y + ny * out * s;
        if (!pointInPolygon([qx, qy], poly)) v.push(sampleClamped(g, qx, qy));
      }
    }
  }
  if (!v.length) return 0;
  v.sort((p, q) => p - q);
  return v[Math.floor(v.length / 2)];
}

function sampleClamped(g: HeightGrid, x: number, y: number): number {
  const i = Math.max(0, Math.min(g.nx - 1, Math.round((x - g.x0) / g.cell))), j = Math.max(0, Math.min(g.ny - 1, Math.round((y - g.y0) / g.cell)));
  return g.h[j * g.nx + i];
}

function smoothMax(a: number, b: number, k: number): number {
  const d = Math.abs(a - b);
  return d >= k ? Math.max(a, b) : Math.max(a, b) + ((k - d) * (k - d)) / (4 * k);
}

/** The top each landform was last raised to (by area id), for showing in the panel. */
export const lastTops = new Map<string, number>();

/** The top of a landform: its fixed top, or the ground round its rim plus its height. */
export function landformTop(g: HeightGrid, a: Area, ratio = 160): number {
  const lf = landformOf(a, ratio);
  return lf.top ?? rimGround(g, areaPath(a), 4 * lf.k) + lf.height;
}

/**
 * Raise every plateau, mesa and butte on a copy of the grid (the grid itself if there are none). They
 * are applied in drawing order; a later one stands on an earlier one where they overlap.
 */
export function applyLandforms(src: HeightGrid, areas: Area[], ratio = 160): HeightGrid {
  const list = areas.filter((a) => isLandform(a) && a.pts.length >= 3);
  if (!list.length) return src;
  const g = cloneGrid(src);
  const det = groundDetail(src);
  for (const a of list) raise(g, a, ratio, det);
  return g;
}

function raise(g: HeightGrid, a: Area, ratio: number, det: Float32Array) {
  const poly = areaPath(a);
  if (poly.length < 3) return;
  const lf = landformOf(a, ratio), st = lf.style;
  const top = landformTop(g, a, ratio);
  lastTops.set(a.id, top);
  const tanC = Math.tan((st.cliffAngle * Math.PI) / 180), tanT = Math.tan((st.talusAngle * Math.PI) / 180);
  // how tall the cliff is: its share of the height above the rim's ground
  const base = lf.top !== undefined ? rimGround(g, poly, 4 * lf.k) : top - lf.height;
  const hc = Math.max(0, (top - base) * lf.cliff);
  const band = lf.strata ? st.band * lf.k : 0, ledge = band * st.ledge;
  // reach: past the rim's wobble, down the cliff and the talus to the lowest ground nearby
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  let lo = Infinity;
  for (const v of g.h) if (v < lo) lo = v;
  const cliffRun = hc / tanC + (band > 0 ? Math.ceil(hc / Math.max(band, 1e-6)) * ledge : 0);
  const reach = lf.rough + cliffRun + Math.max(0, top - hc - lo) / tanT + 2 * g.cell;
  const i0 = Math.max(0, Math.floor((x0 - reach - g.x0) / g.cell)), i1 = Math.min(g.nx - 1, Math.ceil((x1 + reach - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((y0 - reach - g.y0) / g.cell)), j1 = Math.min(g.ny - 1, Math.ceil((y1 + reach - g.y0) / g.cell));
  if (i0 > i1 || j0 > j1) return;
  const W = i1 - i0 + 1, H = j1 - j0 + 1;
  const lat = { nx: W, ny: H, cell: g.cell, x0: g.x0 + i0 * g.cell, y0: g.y0 + j0 * g.cell };
  const dist = distanceField(lat, [[...poly, poly[0]]], [], reach + lf.rough + 2 * g.cell);
  const n1 = makeNoise2(seedOf(a.id)), n2 = makeNoise2(seedOf(a.id) ^ 0x5bd1e995);
  const rs = Math.max(4, st.roughScale * lf.k);
  const blend = 1.5 * lf.k;
  const isIn = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) insideRow(poly, lat.y0 + j * g.cell, W, (i) => lat.x0 + i * g.cell, isIn, j * W);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x = lat.x0 + i * g.cell, y = lat.y0 + j * g.cell, inside = isIn[j * W + i] === 1;
    // (deep inside, beyond the distance field's reach, it's all top)
    const d0 = Number.isFinite(dist[j * W + i]) ? dist[j * W + i] : inside ? Infinity : NaN;
    if (d0 !== d0) continue;
    // signed distance beyond the rim, the rim wandering in and out by up to `rough`
    // (the noise spans about ±0.5: doubled, so the rim wanders up to about `rough` either way)
    const wob = lf.rough * (1.4 * n1(x / rs, y / rs) + 0.6 * n2(x / (rs * 0.35), y / (rs * 0.35)));
    const u = (inside ? -d0 : d0) + wob;
    const k = (j0 + j) * g.nx + i0 + i, gnd = g.h[k];
    if (u <= 0) {
      // the top: flat, keeping a little of the ground's texture
      g.h[k] = top + 0.3 * det[k];
      continue;
    }
    const drop = flankDrop(u, hc, tanC, tanT, band, ledge);
    // loose rock on the talus: a little roughness, none on the cliff face
    const rubble = drop > hc ? 0.4 * lf.k * n2(x / (3 * lf.k), y / (3 * lf.k)) : 0;
    const flank = top - drop + rubble;
    if (flank <= gnd - blend) continue;
    g.h[k] = smoothMax(gnd, flank, blend);
  }
}
