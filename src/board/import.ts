import type { ManifoldToplevel } from 'manifold-3d';
import { Polygon, Vec2, bbox, polygonArea } from '../core';
import { Board, BoardHole, normaliseRings, normaliseOrigin, extractHoles } from './board';
import type { TriMesh } from '../geometry/mesh';
import { manifoldFromTriMesh } from '../geometry/mesh';

// ---------- SVG (browser only: uses the DOM to flatten curves) ----------
export function boardFromSVG(text: string): Board {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const src = doc.querySelector('svg');
  if (!src) throw new Error('No <svg> element found');
  const host = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement;
  // mm per user unit, from the root's width and viewBox (96 dpi CSS pixels if no physical width)
  let unit = 25.4 / 96;
  const vb = src.getAttribute('viewBox')?.split(/[\s,]+/).map(Number);
  const wAttr = src.getAttribute('width');
  const mmW = wAttr ? toMM(wAttr) : null;
  if (vb && vb.length === 4 && vb[2] > 0 && mmW) unit = mmW / vb[2];
  // Render the host 1 user unit = 1 px so getCTM() returns positions in user units.
  if (vb && vb.length === 4) { host.setAttribute('viewBox', vb.join(' ')); host.setAttribute('width', String(vb[2])); host.setAttribute('height', String(vb[3])); }
  host.style.cssText = 'position:absolute;left:-99999px;top:0;visibility:hidden';
  host.innerHTML = src.innerHTML;
  document.body.appendChild(host);
  try {
    const rings: Polygon[] = [];
    const sampleEl = (el: SVGGeometryElement) => {
      const L = el.getTotalLength();
      if (!(L > 0)) return;
      const n = Math.min(4000, Math.max(24, Math.ceil(L * unit / 1.0)));
      const m = el.getCTM();
      const pts: Vec2[] = [];
      for (let k = 0; k < n; k++) {
        let p = el.getPointAtLength((L * k) / n);
        if (m) p = p.matrixTransform(m);
        pts.push([p.x * unit, -p.y * unit]);
      }
      rings.push(pts);
    };
    host.querySelectorAll('path').forEach((path) => {
      for (const d of splitSubpaths(path)) {
        const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        el.setAttribute('d', d);
        const t = path.getAttribute('transform'); if (t) el.setAttribute('transform', t);
        path.parentNode!.appendChild(el);
        sampleEl(el);
        el.remove();
      }
    });
    host.querySelectorAll('polygon, polyline, rect, circle, ellipse').forEach((el) => sampleEl(el as SVGGeometryElement));
    if (!rings.length) throw new Error('No closed shapes found in the SVG');
    return finish(rings, 'svg');
  } finally {
    host.remove();
  }
}

function toMM(v: string): number | null {
  const m = /^([\d.]+)\s*(mm|cm|in|px|pt)?$/.exec(v.trim());
  if (!m) return null;
  const n = parseFloat(m[1]);
  return { mm: n, cm: n * 10, in: n * 25.4, pt: (n * 25.4) / 72, px: (n * 25.4) / 96 }[m[2] ?? 'px'] ?? null;
}

/** Split a path's d into subpaths, keeping relative moves correct. */
function splitSubpaths(path: SVGPathElement): string[] {
  const d = path.getAttribute('d') ?? '';
  const pieces = d.split(/(?=[Mm])/).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  let cur: [number, number] = [0, 0];
  for (const piece of pieces) {
    let dd = piece;
    if (piece[0] === 'm' && out.length) dd = `M ${cur[0]} ${cur[1]} ${piece}`;
    out.push(dd);
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    el.setAttribute('d', dd);
    const L = el.getTotalLength?.() ?? 0;
    const closed = /[zZ]\s*$/.test(piece);
    const p = closed ? el.getPointAtLength(0) : el.getPointAtLength(L);
    cur = [p.x, p.y];
  }
  return out;
}

// ---------- DXF ----------
export function boardFromDXF(text: string): Board {
  const lines = text.split(/\r?\n/);
  const pairs: [number, string][] = [];
  for (let k = 0; k + 1 < lines.length; k += 2) pairs.push([parseInt(lines[k].trim(), 10), lines[k + 1].trim()]);
  let scale = 1;
  const ui = pairs.findIndex(([c, v]) => c === 9 && v === '$INSUNITS');
  if (ui >= 0) scale = ({ 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 } as Record<number, number>)[parseInt(pairs[ui + 1][1], 10)] ?? 1;
  const closed: Polygon[] = [];
  const loose: Vec2[][] = [];
  let k = pairs.findIndex(([c, v]) => c === 2 && v === 'ENTITIES');
  if (k < 0) k = 0;
  const get = (start: number) => {
    const ent: [number, string][] = [];
    let i = start + 1;
    while (i < pairs.length && pairs[i][0] !== 0) ent.push(pairs[i++]);
    return { ent, next: i };
  };
  while (k < pairs.length) {
    if (pairs[k][0] !== 0) { k++; continue; }
    const type = pairs[k][1];
    if (type === 'ENDSEC') break;
    const { ent, next } = get(k);
    const num = (code: number, d = 0) => { const e = ent.find(([c]) => c === code); return e ? parseFloat(e[1]) : d; };
    if (type === 'LWPOLYLINE') {
      const pts: Vec2[] = []; const bulges: number[] = [];
      for (let i = 0; i < ent.length; i++) {
        if (ent[i][0] === 10) { pts.push([parseFloat(ent[i][1]), 0]); bulges.push(0); }
        else if (ent[i][0] === 20) pts[pts.length - 1][1] = parseFloat(ent[i][1]);
        else if (ent[i][0] === 42) bulges[bulges.length - 1] = parseFloat(ent[i][1]);
      }
      const isClosed = (num(70) & 1) === 1;
      const poly = withBulges(pts, bulges, isClosed);
      (isClosed ? closed : loose).push(poly);
      k = next;
    } else if (type === 'POLYLINE') {
      const pts: Vec2[] = []; const bulges: number[] = [];
      const isClosed = (num(70) & 1) === 1;
      let i = next;
      while (i < pairs.length && !(pairs[i][0] === 0 && pairs[i][1] === 'SEQEND')) {
        if (pairs[i][0] === 0 && pairs[i][1] === 'VERTEX') {
          const v = get(i);
          const vn = (c: number) => { const e = v.ent.find(([cc]) => cc === c); return e ? parseFloat(e[1]) : 0; };
          pts.push([vn(10), vn(20)]); bulges.push(vn(42));
          i = v.next;
        } else i++;
      }
      (isClosed ? closed : loose).push(withBulges(pts, bulges, isClosed));
      k = i + 1;
    } else if (type === 'LINE') {
      loose.push([[num(10), num(20)], [num(11), num(21)]]); k = next;
    } else if (type === 'CIRCLE') {
      const c: Vec2 = [num(10), num(20)], r = num(40);
      closed.push(arcPts(c, r, 0, 360, true)); k = next;
    } else if (type === 'ARC') {
      loose.push(arcPts([num(10), num(20)], num(40), num(50), num(51), false)); k = next;
    } else if (type === 'SPLINE') {
      const pts: Vec2[] = [];
      for (let i = 0; i < ent.length; i++) { if (ent[i][0] === 10) pts.push([parseFloat(ent[i][1]), 0]); else if (ent[i][0] === 20) pts[pts.length - 1][1] = parseFloat(ent[i][1]); }
      ((num(70) & 1) === 1 ? closed : loose).push(pts); k = next;
    } else k = next;
  }
  closed.push(...chain(loose));
  if (!closed.length) throw new Error('No closed outline found in the DXF');
  return finish(closed.map((r) => r.map(([x, y]) => [x * scale, y * scale] as Vec2)), 'dxf');
}

function arcPts(c: Vec2, r: number, a0: number, a1: number, full: boolean): Vec2[] {
  let sweep = a1 - a0; if (sweep <= 0) sweep += 360;
  const n = Math.max(8, Math.ceil((sweep / 360) * 2 * Math.PI * r / 1.5));
  const out: Vec2[] = [];
  for (let k = 0; k <= (full ? n - 1 : n); k++) { const a = ((a0 + (sweep * k) / n) * Math.PI) / 180; out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]); }
  return out;
}

function withBulges(pts: Vec2[], bulges: number[], closed: boolean): Vec2[] {
  const out: Vec2[] = [];
  const n = pts.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % n], bl = bulges[i];
    out.push(a);
    if (!bl) continue;
    const theta = 4 * Math.atan(bl);
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2)) * Math.sign(bl) * (Math.abs(theta) > Math.PI ? -1 : 1);
    const ux = (b[0] - a[0]) / chord, uy = (b[1] - a[1]) / chord;
    const c: Vec2 = [mid[0] - uy * h, mid[1] + ux * h];
    const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
    const steps = Math.max(4, Math.ceil(Math.abs(theta) * r / 1.5));
    for (let s = 1; s < steps; s++) { const t = a0 + (theta * s) / steps; out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]); }
  }
  if (!closed) out.push(pts[n - 1]);
  return out;
}

/** Join open polylines end-to-end into closed loops. */
function chain(segs: Vec2[][], tol = 0.05): Polygon[] {
  const pool = segs.filter((s) => s.length >= 2).map((s) => s.slice());
  const loops: Polygon[] = [];
  const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;
  while (pool.length) {
    let cur = pool.pop()!;
    let grew = true;
    while (grew && !near(cur[0], cur[cur.length - 1])) {
      grew = false;
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i];
        if (near(cur[cur.length - 1], s[0])) cur = cur.concat(s.slice(1));
        else if (near(cur[cur.length - 1], s[s.length - 1])) cur = cur.concat(s.slice(0, -1).reverse());
        else continue;
        pool.splice(i, 1); grew = true; break;
      }
    }
    if (near(cur[0], cur[cur.length - 1]) && cur.length > 3) loops.push(cur.slice(0, -1));
  }
  return loops;
}

function finish(rings: Polygon[], source: Board['source']): Board {
  const norm = normaliseRings(rings.filter((r) => Math.abs(polygonArea(r)) > 1));
  const { rings: kept, holes } = extractHoles(norm);
  return normaliseOrigin({ rings: kept, holes, source });
}

// ---------- STL / 3MF ----------
/**
 * Find the highest large upward-facing flat surface and use its outline (including holes).
 * Falls back to the model's top-down silhouette. Small bumps above the surface are reported as pins.
 */
export function boardFromMesh(wasm: ManifoldToplevel, tm: TriMesh): { board: Board; method: 'top-surface' | 'silhouette'; topZ: number } {
  const p = tm.positions, idx = tm.indices;
  const groups = new Map<number, { area: number; tris: number[] }>();
  const all = bbox(Array.from({ length: p.length / 3 }, (_, v) => [p[v * 3], p[v * 3 + 1]] as Vec2));
  const fullArea = (all.maxX - all.minX) * (all.maxY - all.minY);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (!l || nz / l < 0.995) continue;
    const z = Math.round(((p[a + 2] + p[b + 2] + p[c + 2]) / 3) / 0.2) * 0.2;
    const g = groups.get(z) ?? { area: 0, tris: [] };
    g.area += l / 2; g.tris.push(t);
    groups.set(z, g);
  }
  const zs = [...groups.keys()].sort((a, b) => b - a);
  const topZ = zs.find((z) => groups.get(z)!.area >= 0.3 * fullArea);
  let rings: Polygon[] = [];
  let method: 'top-surface' | 'silhouette' = 'top-surface';
  if (topZ !== undefined) {
    const polys: Vec2[][] = groups.get(topZ)!.tris.map((t) => [idx[t], idx[t + 1], idx[t + 2]].map((v) => [p[v * 3], p[v * 3 + 1]] as Vec2));
    const cs = new wasm.CrossSection(polys, 'Positive');
    const clean = cs.offset(0.05, 'Miter', 2).offset(-0.05, 'Miter', 2).simplify(0.02);
    rings = clean.toPolygons().map((r) => r.map((q) => [q[0], q[1]] as Vec2));
    cs.delete(); clean.delete();
  }
  let manifold = null as ReturnType<typeof manifoldFromTriMesh>['manifold'] | null;
  if (!rings.length) {
    method = 'silhouette';
    manifold = manifoldFromTriMesh(wasm, tm, true).manifold;
    const proj = manifold.project();
    rings = proj.toPolygons().map((r) => r.map((q) => [q[0], q[1]] as Vec2));
    proj.delete();
  }
  const norm = normaliseRings(rings);
  const { rings: kept, holes } = extractHoles(norm);
  // pins sticking up from the top surface
  const pins: BoardHole[] = [];
  if (topZ !== undefined) {
    try {
      manifold ??= manifoldFromTriMesh(wasm, tm, false).manifold;
      const above = manifold.trimByPlane([0, 0, 1], topZ + 0.3);
      if (!above.isEmpty()) {
        for (const part of above.decompose()) {
          const b = part.boundingBox();
          const d = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]);
          if (d <= 15) pins.push({ x: (b.min[0] + b.max[0]) / 2, y: (b.min[1] + b.max[1]) / 2, diameter: d, kind: 'pin' });
        }
      }
    } catch { /* not watertight; skip pin detection */ }
  }
  // a pin leaves a gap in the top surface; that gap is not a hole
  const realHoles = holes.filter((h) => !pins.some((q) => Math.hypot(q.x - h.x, q.y - h.y) < 1));
  const board = normaliseOrigin({ rings: kept, holes: [...realHoles.map((h) => ({ ...h, kind: 'hole' as const })), ...pins], source: 'mesh' });
  return { board, method, topZ: topZ ?? 0 };
}
