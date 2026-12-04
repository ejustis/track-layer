import type { Vec2, Vec3 } from '../core';
import type { BridgeStyle } from '../terrain/fit';

/**
 * Bridge styles as convex pieces. A bridge (track or road) is a deck path: a centre line with the
 * deck's top height at each point and its half-widths either side. Each style is described as a list
 * of convex point sets: the build hulls and unions them into printed parts, and the 3D view draws the
 * same hulls, so the preview is the print.
 *
 * - Deck parts are printed separately and rest in pockets at the ends (and on the supports between).
 * - Supports are printed with the tiles, from the board up to just under the deck.
 */

export interface DeckPath {
  /** Deck centre line and the deck's top (where the roadbed or road surface sits) at each point. */
  line: Vec2[]; top: number[];
  /** Deck half-widths to the left and right of the line (outer faces of the parapets). */
  left: number; right: number;
  /** Slab thickness under the top; parapet wall thickness and height above the top. */
  deck: number; parapet: number; parapetHeight: number;
  style: BridgeStyle;
}

export interface StyleSizes {
  girderDepth: number;
  /** Truss sides: height of the top chord's top above the deck top. */
  trussHeight: number;
  bentSpacing: number;
  archBay: number;
  member: number;
  /** Plain pier thickness along the line. */
  pier: number;
}

export type Hull = Vec3[];

/** Cumulative lengths along a polyline. */
export function cumLength(line: Vec2[]): number[] {
  const cum = [0];
  for (let k = 1; k < line.length; k++) cum.push(cum[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
  return cum;
}

/** Point, unit direction and deck top at distance d along the path. */
export function frameAt(path: DeckPath, cum: number[], d: number): { p: Vec2; u: Vec2; n: Vec2; z: number } {
  const { line, top } = path;
  let k = 1;
  while (k < line.length - 1 && cum[k] < d) k++;
  const a = line[k - 1], b = line[k], L = cum[k] - cum[k - 1] || 1;
  const t = Math.max(0, Math.min(1, (d - cum[k - 1]) / L));
  const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
  return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], u: [ux, uy], n: [-uy, ux], z: top[k - 1] + (top[k] - top[k - 1]) * t };
}

/** The part of a deck path between two distances along it. */
export function slicePath(path: DeckPath, d0: number, d1: number): DeckPath {
  const cum = cumLength(path.line);
  const a = frameAt(path, cum, d0), b = frameAt(path, cum, d1);
  const line: Vec2[] = [a.p], top = [a.z];
  for (let k = 0; k < path.line.length; k++) if (cum[k] > d0 + 1e-6 && cum[k] < d1 - 1e-6) { line.push(path.line[k]); top.push(path.top[k]); }
  line.push(b.p); top.push(b.z);
  return { ...path, line, top };
}

/**
 * A strip along the path between two offsets across it (left positive), from `below` under the deck
 * top to `above` over it, as one convex piece per segment. `grow` pushes the ends out past the path's
 * ends (pockets); inner joints overlap a hair so the union is solid.
 */
export function stripHulls(path: DeckPath, from: number, to: number, below: number, above: number, grow = 0): Hull[] {
  const out: Hull[] = [];
  const { line, top } = path;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1], c = line[k], L = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (L < 1e-6) continue;
    const ux = (c[0] - a[0]) / L, uy = (c[1] - a[1]) / L, nx = -uy, ny = ux, ext = grow > 0 ? grow : 0.3;
    const pts: Vec3[] = [];
    for (const [p, z, e] of [[a, top[k - 1], k === 1 ? -grow : -ext], [c, top[k], k === line.length - 1 ? grow : ext]] as [Vec2, number, number][]) {
      for (const o of [from, to]) for (const dz of [-below, above]) pts.push([p[0] + ux * e + nx * o, p[1] + uy * e + ny * o, z + dz]);
    }
    out.push(pts);
  }
  return out;
}

/** A bar between two points (in plan offset `o` across the path at distances d0, d1), `w` across and `t` thick. */
function bar(path: DeckPath, cum: number[], d0: number, z0: number, d1: number, z1: number, o: number, w: number, t: number): Hull {
  const pts: Vec3[] = [];
  for (const [d, z] of [[d0, z0], [d1, z1]]) {
    const f = frameAt(path, cum, d);
    for (const da of [-t / 2, t / 2]) for (const dn of [-w / 2, w / 2]) for (const dz of [-t / 2, t / 2]) {
      pts.push([f.p[0] + f.u[0] * da + f.n[0] * (o + dn), f.p[1] + f.u[1] * da + f.n[1] * (o + dn), z + dz]);
    }
  }
  return pts;
}

/** A box standing on the board at distance d along the path: `along` thick, from offset a to b across, up to height `zTop`. */
function standing(path: DeckPath, cum: number[], d: number, along: number, a: number, b: number, z0: number, zTop: number): Hull {
  const f = frameAt(path, cum, d), pts: Vec3[] = [];
  for (const da of [-along / 2, along / 2]) for (const o of [a, b]) for (const z of [z0, zTop]) pts.push([f.p[0] + f.u[0] * da + f.n[0] * o, f.p[1] + f.u[1] * da + f.n[1] * o, z]);
  return pts;
}

/** How deep the style's structure reaches under the deck slab (girders). */
export const depthBelow = (style: BridgeStyle, sz: StyleSizes) => (style === 'girder' ? sz.girderDepth : 0);

/** Hulls of one printed deck piece in its style (the path already cut to the piece). */
export function deckHulls(path: DeckPath, sz: StyleSizes): Hull[] {
  const { left, right, deck, parapet, parapetHeight } = path;
  const out: Hull[] = [
    ...stripHulls(path, -right, left, deck, 0),
    ...stripHulls(path, left - parapet, left, 0.01, parapetHeight),
    ...stripHulls(path, -right, -right + parapet, 0.01, parapetHeight),
  ];
  const cum = cumLength(path.line), L = cum[cum.length - 1];
  if (path.style === 'girder') {
    // plate girders hanging under each edge, with stiffeners on their outer faces
    const g = sz.girderDepth;
    out.push(...stripHulls(path, left - parapet, left, deck + g, 0), ...stripHulls(path, -right, -right + parapet, deck + g, 0));
    const n = Math.max(2, Math.round(L / Math.max(8, g * 2.5)));
    for (let k = 0; k <= n; k++) {
      const d = Math.min(L - sz.member / 2, Math.max(sz.member / 2, (L * k) / n));
      const f = frameAt(path, cum, d);
      for (const o of [left + sz.member / 2 - 0.3, -right - sz.member / 2 + 0.3]) {
        out.push(bar(path, cum, d, f.z - deck - g + sz.member / 2, d, f.z - sz.member / 2, o, sz.member, sz.member));
      }
    }
  } else if (path.style === 'truss') {
    // Warren truss sides with verticals: the parapet is the bottom chord; a top chord, verticals and
    // diagonals; struts across the top at every panel point (above the train's clearance)
    const H = sz.trussHeight, m = sz.member, chord = parapet;
    const n = Math.max(2, Math.round(L / Math.max(10, H * 0.9)));
    const sides: [number, number][] = [[left - chord / 2, chord], [-right + chord / 2, chord]];
    for (const [o] of sides) {
      out.push(...stripHulls(path, o - chord / 2, o + chord / 2, -(H - chord), H));
    }
    const zAt = (d: number) => frameAt(path, cum, d).z;
    for (let k = 0; k <= n; k++) {
      const d = Math.min(L - m / 2, Math.max(m / 2, (L * k) / n));
      for (const [o, w] of sides) out.push(bar(path, cum, d, zAt(d) + parapetHeight - m / 2, d, zAt(d) + H - chord / 2, o, w, m));
      // strut across the top
      const f = frameAt(path, cum, d);
      const pts: Vec3[] = [];
      for (const da of [-m / 2, m / 2]) for (const o of [left - chord, -right + chord]) for (const dz of [H - chord, H]) pts.push([f.p[0] + f.u[0] * da + f.n[0] * o, f.p[1] + f.u[1] * da + f.n[1] * o, f.z + dz]);
      out.push(pts);
      if (k < n) {
        const d1 = Math.min(L - m / 2, (L * (k + 1)) / n);
        const up = k % 2 === 0;
        for (const [o, w] of sides) out.push(bar(path, cum, d, zAt(d) + (up ? parapetHeight : H - chord), d1, zAt(d1) + (up ? H - chord : parapetHeight), o, w, m));
      }
    }
  }
  return out;
}

/**
 * Where a style's supports stand between two distances along the path (the span between the
 * bearings), and where the deck splits. `splits` are the plain-pier positions the span needs for the
 * printer; trestle bents and viaduct piers are spaced by their own rule and the deck splits at the
 * one nearest each wanted split.
 */
export function supportStations(style: BridgeStyle, sz: StyleSizes, from: number, to: number, splits: number[]): { supports: number[]; splits: number[] } {
  if (style === 'girder' || style === 'truss') return { supports: splits.slice(), splits: splits.slice() };
  const span = to - from;
  const step = style === 'trestle' ? sz.bentSpacing : sz.archBay;
  const n = Math.max(1, Math.round(span / step));
  const supports: number[] = [];
  for (let k = 1; k < n; k++) supports.push(from + (span * k) / n);
  const near = splits.map((s) => supports.reduce((b, v) => (Math.abs(v - s) < Math.abs(b - s) ? v : b), supports[0] ?? s));
  return { supports, splits: [...new Set(near)].filter((v) => v !== undefined).sort((a, b) => a - b) };
}

/**
 * Hulls of the supports, printed with the tiles: from the board up to just under the deck (`gap` below
 * its underside). `from`/`to`: the span between the bearings; `supports`: from supportStations.
 */
export function supportHulls(path: DeckPath, sz: StyleSizes, from: number, to: number, supports: number[], gap: number): Hull[] {
  const cum = cumLength(path.line), out: Hull[] = [];
  const { left, right, deck } = path;
  const under = (d: number) => frameAt(path, cum, d).z - deck - depthBelow(path.style, sz) - gap;
  if (path.style === 'girder' || path.style === 'truss') {
    for (const d of supports) out.push(standing(path, cum, d, sz.pier, -right - 1, left + 1, 0, under(d)));
    return out;
  }
  if (path.style === 'trestle') {
    const m = sz.member * 1.3, half = (left + right) / 2, mid = (left - right) / 2;
    for (const d of supports) {
      const zt = under(d);
      if (zt <= m) continue;
      const topO = half * 0.55, batter = 0.12, botO = topO + batter * zt;
      // two raked posts, a cap beam across the top and a sill along the bottom
      for (const s of [1, -1]) out.push(rakeAcross(path, cum, d, mid + s * botO, m / 2, mid + s * topO, zt - m, m));
      out.push(standing(path, cum, d, m, mid - half, mid + half, zt - m * 1.2, zt));
      // bracing: a girt and an X every storey
      const storey = Math.max(10, half * 1.6);
      for (let z = storey; z < zt - m * 1.5; z += storey) {
        const oAt = (zz: number) => topO + batter * (zt - zz);
        out.push(standing(path, cum, d, m * 0.8, mid - oAt(z), mid + oAt(z), z - m * 0.4, z + m * 0.4));
        const z0 = z - storey;
        out.push(rakeAcross(path, cum, d, mid - oAt(z0), z0 + m / 2, mid + oAt(z), z, m * 0.7));
        out.push(rakeAcross(path, cum, d, mid + oAt(z0), z0 + m / 2, mid - oAt(z), z, m * 0.7));
      }
    }
    // stringers under the deck between bents, so the deck has a line of support all along
    const stops = [from, ...supports, to];
    for (let k = 0; k + 1 < stops.length; k++) {
      for (const o of [mid + half * 0.45, mid - half * 0.45]) {
        const d0 = stops[k], d1 = stops[k + 1];
        if (d1 - d0 < 1) continue;
        out.push(bar(path, cum, d0, under(d0) - m * 0.6, d1, under(d1) - m * 0.6, o, m, m * 1.2));
      }
    }
    return out;
  }
  // viaduct: a masonry wall the deck's width with round (or, when low, segmental) arches between piers
  const stops = [from, ...supports, to];
  const pierW = Math.max(sz.member * 3, sz.archBay * 0.22);
  const ds = 2;
  for (let k = 0; k + 1 < stops.length; k++) {
    const c0 = stops[k], c1 = stops[k + 1], mid = (c0 + c1) / 2;
    const R = Math.max(1, (c1 - c0 - pierW) / 2);
    for (let d = c0; d < c1 - 1e-6; d += ds) {
      const e = Math.min(c1, d + ds), zt0 = under(d), zt1 = under(e);
      const ring = Math.max(sz.member * 1.5, R * 0.18);
      const crown = Math.min(zt0, zt1) - ring;
      const zb = (x: number) => {
        const u = Math.abs(x - mid);
        if (u >= R || crown <= 1) return 0;
        const rise = Math.min(R, crown * 0.85);
        const Rs = (R * R + rise * rise) / (2 * rise);
        return Math.max(0, crown - rise + (Math.sqrt(Math.max(0, Rs * Rs - u * u)) - (Rs - rise)));
      };
      const b0 = zb(d), b1 = zb(e);
      const pts: Vec3[] = [];
      for (const [dd, zb_, zt] of [[d, b0, zt0], [e, b1, zt1]] as [number, number, number][]) {
        const f = frameAt(path, cum, dd), ext = dd === d ? -0.05 : 0.05;
        for (const o of [-right, left]) for (const z of [zb_, zt]) pts.push([f.p[0] + f.u[0] * ext + f.n[0] * o, f.p[1] + f.u[1] * ext + f.n[1] * o, z]);
      }
      if (Math.max(zt0 - b0, zt1 - b1) > 0.2) out.push(pts);
    }
  }
  return out;
}

/** A bar leaning across the path at distance d: from offset o0 at z0 to offset o1 at z1, m square. */
function rakeAcross(path: DeckPath, cum: number[], d: number, o0: number, z0: number, o1: number, z1: number, m: number): Hull {
  const f = frameAt(path, cum, d), pts: Vec3[] = [];
  for (const [o, z] of [[o0, z0], [o1, z1]]) for (const da of [-m / 2, m / 2]) for (const dn of [-m / 2, m / 2]) for (const dz of [-m / 2, m / 2]) {
    pts.push([f.p[0] + f.u[0] * da + f.n[0] * (o + dn), f.p[1] + f.u[1] * da + f.n[1] * (o + dn), z + dz]);
  }
  return pts;
}

/** One printed bridge, ready to build or draw: its deck path, span (between the bearings), supports and deck splits. */
export interface StyledBridge {
  path: DeckPath;
  /** Span between the bearings, as distances along the path. */
  from: number; to: number;
  /** Supports (piers, bents, arch piers) and where the deck splits, as distances along the path. */
  supports: number[]; splits: number[];
  /** Over water (track bridges) and the road it carries (road bridges). */
  water?: boolean; road?: string; name?: string;
}

/** Distance along a polyline to the point nearest p, and how far off it p is. */
export function distanceAlong(line: Vec2[], p: Vec2): { s: number; d: number } {
  let best = { s: 0, d: Infinity }, acc = 0;
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1], b = line[k], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy, L = Math.sqrt(L2);
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    const d = Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
    if (d < best.d) best = { s: acc + L * t, d };
    acc += L;
  }
  return best;
}

interface TrackRunLike { deck: Vec2[][]; deckRise?: number[][]; piers: { x: number; y: number }[]; style?: BridgeStyle; water: boolean }
interface LevelsLike { roadbedBottom: number; deckHalfWidth: number }
interface SettingsLike extends StyleSizes { deck: number; parapet: number; parapetHeight: number; bearing: number }

/** Track bridges (one per deck line) in their styles. */
export function trackBridges(runs: TrackRunLike[], lv: LevelsLike, bs: SettingsLike): StyledBridge[] {
  const out: StyledBridge[] = [];
  for (const b of runs) b.deck.forEach((line, li) => {
    if (line.length < 2) return;
    const rise = b.deckRise?.[li] ?? line.map(() => 0);
    const path: DeckPath = { line, top: line.map((_, k) => lv.roadbedBottom + (rise[k] ?? 0)), left: lv.deckHalfWidth, right: lv.deckHalfWidth, deck: bs.deck, parapet: bs.parapet, parapetHeight: bs.parapetHeight, style: b.style ?? 'girder' };
    const cum = cumLength(line), L = cum[cum.length - 1];
    const wanted = b.piers.map((q) => distanceAlong(line, [q.x, q.y])).filter((c) => c.d < 1 && c.s > 1 && c.s < L - 1).map((c) => c.s).sort((x, y) => x - y);
    const from = Math.min(bs.bearing, L / 2), to = Math.max(L - bs.bearing, L / 2);
    const st = supportStations(path.style, bs, from, to, wanted);
    out.push({ path, from, to, supports: st.supports, splits: st.splits, water: b.water });
  });
  return out;
}

interface RoadBridgeLike { line: Vec2[]; top: number[]; left: number; right: number; deck: number; parapet: number; parapetHeight: number; style?: BridgeStyle; s0: number; s1: number; start: number; piers: { at: number }[]; road: string; name: string }

/** Road bridges in their styles. */
export function roadBridgesStyled(rbs: RoadBridgeLike[], bs: StyleSizes): StyledBridge[] {
  return rbs.map((rb) => {
    const path: DeckPath = { line: rb.line, top: rb.top, left: rb.left, right: rb.right, deck: rb.deck, parapet: rb.parapet, parapetHeight: rb.parapetHeight, style: rb.style ?? 'girder' };
    const from = rb.s0 - rb.start, to = rb.s1 - rb.start;
    const st = supportStations(path.style, bs, from, to, rb.piers.map((q) => q.at).sort((a, b) => a - b));
    return { path, from, to, supports: st.supports, splits: st.splits, road: rb.road, name: rb.name, water: true };
  });
}

/** The deck pieces of a bridge between its splits (a hair of gap over each split). */
export function deckPieces(b: StyledBridge, gap: number): { path: DeckPath; length: number; ends: 'both' | 'one' | 'none' }[] {
  const L = cumLength(b.path.line).slice(-1)[0];
  const stops = [0, ...b.splits.filter((s) => s > 1 && s < L - 1), L];
  const out: { path: DeckPath; length: number; ends: 'both' | 'one' | 'none' }[] = [];
  for (let k = 0; k + 1 < stops.length; k++) {
    const d0 = stops[k] + (k ? gap / 2 : 0), d1 = stops[k + 1] - (k + 2 < stops.length ? gap / 2 : 0);
    if (d1 - d0 < 1) continue;
    const ends = stops.length === 2 ? 'both' : k === 0 || k === stops.length - 2 ? 'one' : 'none';
    out.push({ path: slicePath(b.path, d0, d1), length: stops[k + 1] - stops[k], ends });
  }
  return out;
}

/** The pocket the deck rests in at each end: the deck's outline grown by `tol`, deep enough for its girders. */
export function pocketHulls(b: StyledBridge, sz: StyleSizes, tol: number, above: number): Hull[] {
  const p = b.path, up = p.style === 'truss' ? Math.max(above, sz.trussHeight + 2) : above;
  return stripHulls(p, -p.right - tol, p.left + tol, p.deck + depthBelow(p.style, sz) + tol, up, tol);
}

export const STYLE_NAMES: Record<BridgeStyle, string> = { girder: 'Girder', truss: 'Truss', trestle: 'Trestle', viaduct: 'Viaduct' };
