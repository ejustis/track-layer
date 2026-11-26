import type { ManifoldToplevel, Manifold } from 'manifold-3d';
import type { Vec2 } from '../core';
import { pointInRings, distToRings } from '../core';
import type { Seam, Tile } from '../pipeline/tiling';
import type { JointSettings, FixingSettings, PrintSettings } from '../project/types';
import type { BoardHole } from '../board/board';
import { disc } from '../geometry/mesh';

/**
 * Every joint, fixing and lid style follows the same three steps:
 *   1. positions  - work out where features go (avoiding track, tunnels, holes and thin ground)
 *   2. cutters    - the shapes added to / cut from a tile, plus 2D "keep solid" zones for hollowing
 *   3. hardware   - what the user needs to buy or print
 */
export interface FeatureCtx {
  heightAt: (x: number, y: number) => number;
  clearOf: (p: Vec2, r: number) => boolean;
  print: PrintSettings;
}

export interface Cutters {
  add: Manifold[];
  sub: Manifold[];
  keep: Vec2[][];          // 2D zones the cavity must not enter
  footprintAdd: Vec2[][];  // puzzle tabs
  footprintSub: Vec2[][];  // puzzle sockets
}

export const emptyCutters = (): Cutters => ({ add: [], sub: [], keep: [], footprintAdd: [], footprintSub: [] });

export interface HardwareItem { item: string; qty: number; note?: string }

export interface JointFeature {
  style: 'pins' | 'puzzle' | 'magnets';
  seam: number;
  p: Vec2;           // on the seam line
  axis: 'x' | 'y';
  a: string; b: string;
  z: number;
  polarity?: { a: 'N' | 'S'; b: 'N' | 'S' }; // pole facing out of each tile
  tabOwner?: 'a' | 'b';
}

export interface FixingFeature { style: 'screws' | 'pins'; tile: string; p: Vec2; fromBoard: boolean }

// ---------------- joints ----------------

export function jointExtra(j: JointSettings): number {
  return j.style === 'puzzle' ? j.puzzle.size + j.puzzle.clearance : 0;
}

export function planJoints(seams: Seam[], j: JointSettings, ctx: FeatureCtx, warnings: string[]): JointFeature[] {
  if (j.style === 'none') return [];
  const out: JointFeature[] = [];
  const skipped = new Map<string, number>();
  seams.forEach((s, si) => {
    const len = s.to - s.from;
    const inset = 15;
    if (len < 2 * inset) return;
    let positions: number[];
    if (j.style === 'puzzle') {
      const n = Math.max(1, j.puzzle.perEdge);
      positions = Array.from({ length: n }, (_, k) => s.from + (len * (k + 1)) / (n + 1));
    } else {
      const spacing = j.style === 'pins' ? j.pins.spacing : j.magnets.spacing;
      const n = Math.max(1, Math.floor((len - 2 * inset) / spacing) + 1);
      positions = n === 1 ? [s.from + len / 2] : Array.from({ length: n }, (_, k) => s.from + inset + ((len - 2 * inset) * k) / (n - 1));
    }
    const r = j.style === 'pins' ? j.pins.diameter / 2 + 4 : j.style === 'magnets' ? j.magnets.diameter / 2 + 4 : j.puzzle.size;
    const need = j.style === 'pins' ? j.pins.diameter + 3 * ctx.print.wall + 1
      : j.style === 'magnets' ? j.magnets.diameter + j.magnets.clearance + 1 + 1.5 * ctx.print.wall : ctx.print.minFloor + 2;
    positions.forEach((v, k) => {
      const tries = [0, 0.3, -0.3, 0.6, -0.6].map((f) => v + f * (j.style === 'puzzle' ? len / (positions.length + 1) / 2 : (j.style === 'pins' ? j.pins.spacing : j.magnets.spacing) / 2));
      const ok = tries.find((t) => {
        if (t < s.from + inset || t > s.to - inset) return false;
        const p: Vec2 = s.axis === 'x' ? [s.at, t] : [t, s.at];
        const off = j.style === 'puzzle' ? j.puzzle.size : 3;
        const pa: Vec2 = s.axis === 'x' ? [s.at - off, t] : [t, s.at - off];
        const pb: Vec2 = s.axis === 'x' ? [s.at + off, t] : [t, s.at + off];
        return ctx.clearOf(p, r) && Math.min(ctx.heightAt(...pa), ctx.heightAt(...pb), ctx.heightAt(...p)) >= need;
      });
      if (ok === undefined) { skipped.set(`${s.a}|${s.b}`, (skipped.get(`${s.a}|${s.b}`) ?? 0) + 1); return; }
      const p: Vec2 = s.axis === 'x' ? [s.at, ok] : [ok, s.at];
      const f: JointFeature = { style: j.style as JointFeature['style'], seam: si, p, axis: s.axis, a: s.a, b: s.b, z: 0 };
      if (j.style === 'pins') f.z = ctx.print.wall + j.pins.diameter / 2 + 1;
      if (j.style === 'magnets') { f.z = j.magnets.diameter / 2 + 1; f.polarity = { a: 'N', b: 'S' }; }
      if (j.style === 'puzzle') f.tabOwner = k % 2 === 0 ? 'a' : 'b';
      out.push(f);
    });
  });
  for (const [seam, n] of skipped) warnings.push(`Seam ${seam}: skipped ${n} ${j.style} joint(s), blocked by track, tunnel, hole or thin ground`);
  return out;
}

/** Map local (x: across, y: up, z: along the pin) onto the world, along the seam normal. */
function alongNormal(m: Manifold, axis: 'x' | 'y', p: Vec2, z: number): Manifold {
  const t = axis === 'x'
    ? [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, p[0], p[1], z, 1]
    : [-1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, p[0], p[1], z, 1];
  return m.transform(t as any);
}

/** Teardrop profile (prints without support when horizontal): circle plus a 45° point on top. */
function teardrop(wasm: ManifoldToplevel, r: number) {
  const c = wasm.CrossSection.circle(r, 32);
  const tip = new wasm.CrossSection([[[-r * Math.SQRT1_2, r * Math.SQRT1_2], [0, r * Math.SQRT2], [r * Math.SQRT1_2, r * Math.SQRT1_2], [0, 0]]]);
  const u = c.add(tip); c.delete(); tip.delete();
  return u;
}

export function jointCutters(wasm: ManifoldToplevel, f: JointFeature, tile: Tile, j: JointSettings, out: Cutters): void {
  const side: 'a' | 'b' | null = tile.id === f.a ? 'a' : tile.id === f.b ? 'b' : null;
  if (!side) return;
  const sgn = side === 'a' ? -1 : 1; // direction into this tile from the seam
  const n: Vec2 = f.axis === 'x' ? [1, 0] : [0, 1];
  const t: Vec2 = f.axis === 'x' ? [0, 1] : [1, 0];
  const at = (u: number, v: number): Vec2 => [f.p[0] + n[0] * u + t[0] * v, f.p[1] + n[1] * u + t[1] * v];
  const rect = (u0: number, u1: number, v0: number, v1: number): Vec2[] => {
    const pts = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
    const area = (pts[1][0] - pts[0][0]) * (pts[2][1] - pts[0][1]) - (pts[2][0] - pts[0][0]) * (pts[1][1] - pts[0][1]);
    return area < 0 ? pts.reverse() : pts;
  };
  if (f.style === 'pins') {
    const r = (j.pins.diameter + j.pins.clearance) / 2;
    const L = j.pins.length + 2 * j.pins.clearance;
    const prof = teardrop(wasm, r);
    const bar = prof.extrude(L).translate([0, 0, -L / 2]);
    out.sub.push(alongNormal(bar, f.axis, f.p, f.z));
    prof.delete(); bar.delete();
    out.keep.push(rect(sgn * 0.01, sgn * (L / 2 + 4), -r - 4, r + 4));
  } else if (f.style === 'magnets') {
    const { diameter: d, thickness: th, clearance: c, skin } = j.magnets;
    const u0 = sgn * skin, u1 = sgn * (skin + th + c);
    const cs = new wasm.CrossSection([rect(Math.min(u0, u1), Math.max(u0, u1), -(d + c) / 2, (d + c) / 2)]);
    out.sub.push(cs.extrude(f.z + (d + c) / 2 + 1).translate([0, 0, -1]));
    cs.delete();
    out.keep.push(rect(sgn * 0.01, sgn * (skin + th + c + 4), -(d + c) / 2 - 4, (d + c) / 2 + 4));
  } else if (f.style === 'puzzle') {
    const s = j.puzzle.size;
    const owner = f.tabOwner === 'a' ? -1 : 1; // tab grows from the owner into the other tile
    const tab = puzzleTab(s, f.p, n, t, -owner);
    if ((side === 'a' && f.tabOwner === 'a') || (side === 'b' && f.tabOwner === 'b')) out.footprintAdd.push(tab);
    else out.footprintSub.push(puzzleTab(s, f.p, n, t, -owner, j.puzzle.clearance));
  }
}

/** Classic jigsaw tab: neck then round head, protruding in direction dir along the seam normal. */
function puzzleTab(s: number, p: Vec2, n: Vec2, t: Vec2, dir: number, grow = 0): Vec2[] {
  const pts: Vec2[] = [];
  const neck = s * 0.22 + grow, headR = s * 0.35 + grow, headC = s * 0.6;
  const map = (u: number, v: number): Vec2 => [p[0] + n[0] * u * dir + t[0] * v, p[1] + n[1] * u * dir + t[1] * v];
  const alpha = Math.asin(Math.min(1, neck / headR));
  const t0 = -(Math.PI - alpha), sweep = 2 * Math.PI - 2 * alpha;
  pts.push(map(-1, -neck));
  for (let k = 0; k <= 32; k++) {
    const a = t0 + (sweep * k) / 32;
    pts.push(map(headC + headR * Math.cos(a), headR * Math.sin(a)));
  }
  pts.push(map(-1, neck));
  // orientation
  let area = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; area += a[0] * b[1] - b[0] * a[1]; }
  return area < 0 ? pts.reverse() : pts;
}

export function jointHardware(features: JointFeature[], j: JointSettings): HardwareItem[] {
  if (j.style === 'pins') return [{ item: j.pins.printed ? `Printed pin ${j.pins.diameter}×${j.pins.length} mm` : `Dowel ${j.pins.diameter}×${j.pins.length} mm`, qty: features.length }];
  if (j.style === 'magnets') return [{ item: `Disc magnet ${j.magnets.diameter}×${j.magnets.thickness} mm`, qty: features.length * 2, note: 'Check polarity on the assembly map before gluing' }];
  return [];
}

// ---------------- fixings ----------------

export function planFixings(tiles: Tile[], fx: FixingSettings, holes: BoardHole[], ctx: FeatureCtx, warnings: string[]): FixingFeature[] {
  if (fx.style === 'glue') return [];
  const style = fx.style;
  const useBoard = style === 'screws' ? fx.screws.useBoardHoles : fx.pins.useBoardHoles;
  const spacing = style === 'screws' ? fx.screws.spacing : fx.pins.spacing;
  const r = style === 'screws' ? Math.max(fx.screws.insert ? fx.screws.insertDiameter : fx.screws.pilot, 3) * 1.5 + ctx.print.wall : fx.pins.diameter / 2 + 4;
  const need = (style === 'screws' ? (fx.screws.insert ? fx.screws.insertDepth : fx.screws.bossDepth) : fx.pins.depth) + ctx.print.minFloor;
  const out: FixingFeature[] = [];
  for (const tile of tiles) {
    const inside = (p: Vec2) => pointInRings(p, tile.rings) && distToRings(p, tile.rings) > r + 3;
    if (useBoard && holes.length) {
      const hs = holes.filter((h) => inside([h.x, h.y]));
      for (const h of hs) out.push({ style, tile: tile.id, p: [h.x, h.y], fromBoard: true });
      if (!hs.length) warnings.push(`Tile ${tile.id}: none of the board's holes fall inside it`);
      continue;
    }
    const b = tile.bounds;
    const cand: Vec2[] = [];
    const nx = Math.max(1, Math.round((b.maxX - b.minX) / spacing)), ny = Math.max(1, Math.round((b.maxY - b.minY) / spacing));
    for (let i = 0; i < nx; i++) for (let k = 0; k < ny; k++) {
      cand.push([b.minX + ((i + 0.5) * (b.maxX - b.minX)) / nx, b.minY + ((k + 0.5) * (b.maxY - b.minY)) / ny]);
    }
    // corners help stop rocking
    const inset = r + 15;
    cand.push([b.minX + inset, b.minY + inset], [b.maxX - inset, b.maxY - inset], [b.maxX - inset, b.minY + inset], [b.minX + inset, b.maxY - inset]);
    const ok = (p: Vec2) => inside(p) && ctx.clearOf(p, r) && ctx.heightAt(p[0], p[1]) >= need;
    let chosen: Vec2[] = [];
    for (const c of cand) {
      let p: Vec2 | undefined = c;
      if (!ok(p)) p = [[10, 0], [-10, 0], [0, 10], [0, -10], [20, 20], [-20, -20], [20, -20], [-20, 20]].map(([dx, dy]) => [c[0] + dx, c[1] + dy] as Vec2).find(ok);
      if (p && chosen.every((q) => Math.hypot(q[0] - p![0], q[1] - p![1]) > spacing * 0.5)) chosen.push(p);
    }
    if (chosen.length < 2) warnings.push(`Tile ${tile.id}: only ${chosen.length} ${style === 'screws' ? 'screw' : 'pin'} position(s) found`);
    chosen = chosen.slice(0, 6);
    for (const p of chosen) out.push({ style, tile: tile.id, p, fromBoard: false });
  }
  return out;
}

export function fixingCutters(wasm: ManifoldToplevel, f: FixingFeature, fx: FixingSettings, print: PrintSettings, out: Cutters): void {
  if (f.style === 'screws') {
    const s = fx.screws;
    const dia = s.insert ? s.insertDiameter : s.pilot;
    const depth = s.insert ? s.insertDepth : s.bossDepth;
    const c = wasm.Manifold.cylinder(depth + 1, dia / 2, dia / 2, 24).translate([f.p[0], f.p[1], -1]);
    out.sub.push(c);
    out.keep.push(disc(f.p, dia / 2 + print.wall + 2, 20));
  } else {
    const s = fx.pins;
    const dia = s.diameter + s.clearance;
    out.sub.push(wasm.Manifold.cylinder(s.depth + 1, dia / 2, dia / 2, 24).translate([f.p[0], f.p[1], -1]));
    out.keep.push(disc(f.p, dia / 2 + print.wall + 2, 20));
  }
}

export function fixingHardware(features: FixingFeature[], fx: FixingSettings): HardwareItem[] {
  if (fx.style === 'screws') {
    const items: HardwareItem[] = [{ item: `Screw ${fx.screws.size}`, qty: features.length, note: 'Driven up through the board' }];
    if (fx.screws.insert) items.push({ item: `Heat-set insert ${fx.screws.insertDiameter}×${fx.screws.insertDepth} mm`, qty: features.length });
    return items;
  }
  if (fx.style === 'pins') return [{ item: `Locating pin / dowel ${fx.pins.diameter} mm`, qty: features.length, note: 'Glued into the board' }];
  return [{ item: 'Glue (PVA or construction adhesive)', qty: 1 }];
}
