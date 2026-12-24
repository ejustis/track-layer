import { riverOf } from '../scenery/flatten';
import { zip, strToU8 } from 'fflate';
import { AREA_KINDS, corridor, offsetPolyline, labelPoint, polylineLength, areaSize, roadLine, areaPath, trailEdges } from '../scenery/areas';
import { jsPDF } from 'jspdf';
import type { Project } from '../project/types';
import type { BuildOutput, Part } from '../pipeline/build';
import { getCatalog, piecesOwned, partsForPiece } from '../catalog/catalog';
import { inventoryReport, worldPieces } from '../track/layout';
import { bridgeCaps, bridgeSettings } from '../terrain/fit';
import { trackBridges, roadBridgesStyled, cumLength, frameAt, STYLE_NAMES } from '../pipeline/bridgestyles';
import { riseOnPath } from '../terrain/grade';
import { sampleSeg } from '../track/geometry';
import { writeSTL, write3MF } from '../geometry/io';
import { bbox, Polygon, Vec2 } from '../core';
import type { Board } from '../board/board';
import type { Assets } from '../project/store';
import { saveLandscape } from '../project/store';
import { estimate } from '../pipeline/filament';

// ---------- parts list ----------
export function partsList(p: Project, out: BuildOutput | null): string {
  const cat = getCatalog(p.scale);
  const rep = inventoryReport(cat, p.layout, p.inventory);
  const lines: string[] = [];
  lines.push(`# ${p.name} (${p.scale} scale)`, '', '## Track pieces', 'piece,used,owned,short,part numbers');
  for (const r of rep.rows) lines.push(`${r.piece},${r.used},${r.owned},${r.short},${r.parts.join(' / ')}`);
  const buy = shoppingList(p);
  lines.push('', '## To buy (shortfall)');
  if (!buy.length) lines.push('Nothing: your inventory covers the layout.');
  for (const b of buy) lines.push(`${b.part} × ${b.packs}  (${b.name})`);
  if (out) {
    lines.push('', '## Hardware', 'item,qty,note');
    for (const h of out.hardware) lines.push(`${h.item},${h.qty},${h.note ?? ''}`);
    const est = estimate(out.parts, p.printer.nozzle ?? 0.4, p.filament);
    lines.push('', '## Printed parts', `file,qty,size mm,fits printer,filament g (${p.filament.material}),print time h (rough),notes`);
    out.parts.forEach((part, i) => lines.push(`${part.name},${part.qty},${part.size.map((v) => v.toFixed(1)).join(' x ')},${part.fits ? 'yes' : 'NO'},${(est.parts[i].grams * part.qty).toFixed(0)},${(est.parts[i].hours * part.qty).toFixed(1)},${part.notes.join('; ')}`));
    lines.push(`total,,,,${est.grams.toFixed(0)},${est.hours.toFixed(1)},"${Math.round(est.metres)} m of ${p.filament.diameter} mm filament with a ${p.printer.nozzle ?? 0.4} mm nozzle; ${p.filament.walls} walls and ${p.filament.infill}% infill; supports, brims and purging not counted"`);
    if (out.warnings.length) { lines.push('', '## Warnings'); for (const w of out.warnings) lines.push(`- ${w}`); }
  }
  return lines.join('\n') + '\n';
}

/** Smallest set of packs that covers each piece shortfall (greedy, prefers the smallest pack). */
export function shoppingList(p: Project): { part: string; packs: number; name: string }[] {
  const cat = getCatalog(p.scale);
  const owned = piecesOwned(cat, p.inventory);
  const used: Record<string, number> = {};
  for (const pc of p.layout.pieces) used[pc.piece] = (used[pc.piece] ?? 0) + 1;
  const out: { part: string; packs: number; name: string }[] = [];
  for (const [piece, u] of Object.entries(used)) {
    const short = u - (owned[piece] ?? 0);
    if (short <= 0) continue;
    const options = partsForPiece(cat, piece).map((pn) => ({ pn, per: cat.parts[pn].contents.find((c) => c.piece === piece)!.qty }))
      .sort((a, b) => a.per - b.per);
    if (!options.length) continue;
    const best = options.find((o) => o.per >= short) ?? options[options.length - 1];
    out.push({ part: best.pn, packs: Math.ceil(short / best.per), name: cat.parts[best.pn].name });
  }
  return out;
}

// ---------- assembly map ----------
export interface MapOptions { width: number; showTrack?: boolean; dark?: boolean }

export function drawAssemblyMap(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, p: Project, board: Board, out: BuildOutput, o: MapOptions): { height: number } {
  const bb = bbox(board.rings[0]);
  const pad = 60;
  const s = (o.width - 2 * pad) / (bb.maxX - bb.minX);
  const H = Math.ceil((bb.maxY - bb.minY) * s + 2 * pad + 60 + ((p.areas ?? []).length ? 20 : 0));
  const X = (x: number) => pad + (x - bb.minX) * s;
  const Y = (y: number) => H - 60 - ((p.areas ?? []).length ? 20 : 0) - pad - (y - bb.minY) * s + 0;
  const poly = (ring: Polygon) => { ctx.beginPath(); ring.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)))); ctx.closePath(); };
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, o.width, H);
  ctx.lineJoin = 'round';
  // tiles
  out.tiling.tiles.forEach((t, i) => {
    ctx.fillStyle = i % 2 ? '#eef2f7' : '#e3e9f1';
    for (const r of t.rings) { poly(r); ctx.fill(); }
    ctx.strokeStyle = '#7a8796'; ctx.lineWidth = 1.5;
    for (const r of t.rings) { poly(r); ctx.stroke(); }
  });
  // scenery areas: plots, then every road's sidewalk band, then every carriageway on top, so roads
  // that meet merge into one surface
  const ratioM = getCatalog(p.scale).ratio;
  const roadsM = (p.areas ?? []).filter((a) => a.shape === 'path' && a.kind === 'road' && a.pts.length >= 2);
  const trailsM = (p.areas ?? []).filter((a) => a.shape === 'path' && a.kind === 'trail' && a.pts.length >= 2);
  const riversM = (p.areas ?? []).filter((a) => a.kind === 'river' && a.pts.length >= 2);
  for (const a of p.areas ?? []) {
    if (a.shape !== 'polygon' || a.pts.length < 3) continue;
    const col = AREA_KINDS[a.kind].color;
    poly(areaPath(a)); ctx.globalAlpha = 0.45; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1;
    ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.stroke();
  }
  const strokeLine = (pts: Vec2[]) => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)))); ctx.stroke(); };
  ctx.lineCap = 'round';
  for (const a of riversM) { ctx.strokeStyle = AREA_KINDS[a.kind].color; ctx.lineWidth = Math.max(1, corridor(a, ratioM).road * s); strokeLine(roadLine(a, ratioM)); }
  // waterfalls: a white bar across the river at the lip (worked out on the fitted ground, where the
  // river's bed already has its steps)
  const capsM = bridgeCaps(getCatalog(p.scale), worldPieces(getCatalog(p.scale), p.layout), p.fit, p.tunnels, p.bridges ?? [], out.fit.rise, p.print.minFloor);
  for (const a of riversM) {
    const half = corridor(a, ratioM).road / 2 + 1;
    for (const f of riverOf(out.fittedGrid, p.areas ?? [], a, ratioM, capsM).falls) {
      const nx = -Math.sin(f.heading) * half, ny = Math.cos(f.heading) * half;
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(2, 3 * s);
      strokeLine([[f.at[0] + nx, f.at[1] + ny], [f.at[0] - nx, f.at[1] - ny]]);
    }
  }
  ctx.lineCap = 'butt'; ctx.lineJoin = 'round';
  for (const a of roadsM) {
    const c = corridor(a, ratioM);
    if (!c.sidewalk) continue;
    ctx.strokeStyle = '#cfc9bd'; ctx.lineWidth = Math.max(1, (c.left + c.right) * s);
    strokeLine(offsetPolyline(roadLine(a, ratioM), (c.left - c.right) / 2));
  }
  for (const a of roadsM) {
    ctx.strokeStyle = AREA_KINDS[a.kind].color; ctx.lineWidth = Math.max(1, corridor(a, ratioM).road * s);
    strokeLine(roadLine(a, ratioM));
  }
  // hiking paths at their wandering width
  for (const a of trailsM) {
    const e = trailEdges(a, ratioM, 3);
    poly([...e.left, ...[...e.right].reverse()]); ctx.fillStyle = AREA_KINDS.trail.color; ctx.fill();
  }
  ctx.font = `${Math.max(10, Math.round(15 * o.width / 2400))}px sans-serif`; ctx.fillStyle = '#333'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const a of p.areas ?? []) if (a.pts.length >= 2) { const [lx, ly] = labelPoint(a); ctx.fillText(a.name, X(lx), Y(ly)); }
  ctx.textBaseline = 'alphabetic';
  // lids
  ctx.fillStyle = 'rgba(160, 110, 40, 0.18)';
  // track
  ctx.strokeStyle = '#333'; ctx.lineWidth = Math.max(1.5, getCatalog(p.scale).constants.roadbedWidth * s * 0.35);
  for (const line of out.fit.centrelines) { ctx.beginPath(); line.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)))); ctx.stroke(); }
  // bridges: the deck in grey under the track line, supports as dark bars, and the style's name
  const lvM = out.fit.levels, bsM = bridgeSettings(getCatalog(p.scale), p.fit);
  const styledM = [...trackBridges(out.fit.bridges ?? [], lvM, bsM), ...roadBridgesStyled(out.fit.roadBridges ?? [], bsM)];
  for (const sb of styledM) {
    const P = sb.path, cum = cumLength(P.line), L = cum[cum.length - 1];
    if (!sb.road) { ctx.strokeStyle = '#6b7280'; ctx.lineWidth = Math.max(2, (P.left + P.right) * s); ctx.lineCap = 'butt'; strokeLine(P.line); }
    ctx.strokeStyle = '#374151'; ctx.lineWidth = P.style === 'trestle' ? 1.5 : 4;
    for (const d of sb.supports) { const f = frameAt(P, cum, d); strokeLine([[f.p[0] + f.n[0] * (P.left + 2), f.p[1] + f.n[1] * (P.left + 2)], [f.p[0] - f.n[0] * (P.right + 2), f.p[1] - f.n[1] * (P.right + 2)]]); }
    const f = frameAt(P, cum, L / 2), off = P.left + 14 / Math.max(s, 1e-6);
    ctx.save(); ctx.fillStyle = '#374151'; ctx.font = `${Math.max(9, Math.round(12 * o.width / 2400))}px sans-serif`; ctx.textAlign = 'center';
    ctx.fillText(STYLE_NAMES[P.style], X(f.p[0] + f.n[0] * off), Y(f.p[1] + f.n[1] * off)); ctx.restore();
  }
  ctx.strokeStyle = '#333'; ctx.lineWidth = Math.max(1.5, getCatalog(p.scale).constants.roadbedWidth * s * 0.35);
  for (const line of out.fit.bridgeLines ?? []) strokeLine(line);
  // the grade: the track's height above its lowest level at each joint where it climbs
  if (out.fit.rise && out.fit.rise.max > 0.05) {
    const wpsM = worldPieces(getCatalog(p.scale), p.layout), seen: Vec2[] = [];
    ctx.save(); ctx.fillStyle = '#1f2937'; ctx.font = `${Math.max(9, Math.round(11 * o.width / 2400))}px sans-serif`; ctx.textAlign = 'left';
    wpsM.forEach((w, k) => w.paths.forEach((seg, pi) => {
      const a = sampleSeg(seg, 1e9)[0];
      if (seen.some((q) => Math.hypot(q[0] - a.x, q[1] - a.y) < 2)) return;
      seen.push([a.x, a.y]);
      ctx.beginPath(); ctx.arc(X(a.x), Y(a.y), 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillText(`+${riseOnPath(out.fit.rise, k, pi, 0).toFixed(1)}`, X(a.x) + 4, Y(a.y) - 4);
    }));
    ctx.restore();
  }
  ctx.setLineDash([6, 5]); ctx.strokeStyle = '#a0522d';
  for (const line of out.fit.tunnelLines) { ctx.beginPath(); line.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)))); ctx.stroke(); }
  ctx.setLineDash([]);
  // board outline
  ctx.strokeStyle = '#111'; ctx.lineWidth = 2.5;
  for (const r of board.rings) { poly(r); ctx.stroke(); }
  // tile ids
  ctx.fillStyle = '#1d3557'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `bold ${Math.max(14, Math.round(28 * o.width / 2400))}px sans-serif`;
  for (const t of out.tiling.tiles) {
    const b = t.bounds;
    const lid = out.lidTiles.includes(t.id) ? ' + lid' : '';
    ctx.fillText(t.id + lid, X((b.minX + b.maxX) / 2), Y((b.minY + b.maxY) / 2));
  }
  // joints
  ctx.font = `bold ${Math.max(10, Math.round(16 * o.width / 2400))}px sans-serif`;
  for (const j of out.joints) {
    const [x, y] = j.p;
    if (j.style === 'magnets' && j.polarity) {
      const off = 9;
      const da: Vec2 = j.axis === 'x' ? [-off, 0] : [0, off];
      ctx.fillStyle = '#c1121f'; ctx.fillText(j.polarity.a, X(x) + da[0], Y(y) + da[1]);
      ctx.fillStyle = '#1d4ed8'; ctx.fillText(j.polarity.b, X(x) - da[0], Y(y) - da[1]);
    } else {
      ctx.fillStyle = j.style === 'pins' ? '#2a9d8f' : '#6a4c93';
      ctx.beginPath(); ctx.arc(X(x), Y(y), 4, 0, Math.PI * 2); ctx.fill();
    }
  }
  // fixings
  ctx.strokeStyle = '#e76f51'; ctx.lineWidth = 2;
  for (const f of out.fixings) {
    const [x, y] = [X(f.p[0]), Y(f.p[1])];
    ctx.beginPath(); ctx.moveTo(x - 6, y); ctx.lineTo(x + 6, y); ctx.moveTo(x, y - 6); ctx.lineTo(x, y + 6); ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.stroke();
  }
  // portals and separate parts
  ctx.fillStyle = '#a0522d';
  for (const run of out.fit.runs) for (const pt of run.portals) { ctx.beginPath(); ctx.arc(X(pt.x), Y(pt.y), 5, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = '#264653'; ctx.textAlign = 'left';
  for (const m of out.separateModels) ctx.fillText(`▣ ${m.name}`, X(m.at[0]) + 6, Y(m.at[1]));
  // pinned dimensions
  ctx.strokeStyle = '#0a9396'; ctx.fillStyle = '#0a9396'; ctx.lineWidth = 1.5;
  for (const m of p.measurements.filter((mm) => mm.inMap)) {
    ctx.beginPath(); ctx.moveTo(X(m.a[0]), Y(m.a[1])); ctx.lineTo(X(m.b[0]), Y(m.b[1])); ctx.stroke();
    const d = Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]);
    ctx.fillText(`${m.label ? m.label + ': ' : ''}${d.toFixed(1)} mm`, X((m.a[0] + m.b[0]) / 2) + 4, Y((m.a[1] + m.b[1]) / 2) - 6);
  }
  // north arrow + legend
  ctx.fillStyle = '#111'; ctx.textAlign = 'center';
  const ax = o.width - pad / 2 - 10, ay = pad;
  ctx.beginPath(); ctx.moveTo(ax, ay - 20); ctx.lineTo(ax - 9, ay + 8); ctx.lineTo(ax + 9, ay + 8); ctx.closePath(); ctx.fill();
  ctx.fillText('N', ax, ay + 22);
  ctx.textAlign = 'left'; ctx.font = `${Math.max(11, Math.round(18 * o.width / 2400))}px sans-serif`;
  const legend = [
    `${p.name} · ${p.scale} · ${out.tiling.tiles.length} tiles · board ${Math.round(bb.maxX - bb.minX)} × ${Math.round(bb.maxY - bb.minY)} mm`,
    `Dashed brown = tunnel. Grey band = bridge deck (dark bars = piers, bents or arch piers; the style is written beside it).${(out.fit.rise?.max ?? 0) > 0.05 ? ' +N at a rail joint = track height in mm above its lowest level.' : ''} White bar across a river = waterfall. Dots at seams = joints. Red N / blue S = magnet pole facing out of that tile. Orange crosses = board fixings.`,
  ];
  const kinds = [...new Set((p.areas ?? []).map((a) => a.kind))];
  if (kinds.length) {
    // colour key for the scenery areas, on its own line
    let x = pad; const y = H - 40 + legend.length * 20, sz = 12;
    ctx.fillText('Scenery:', x, y); x += ctx.measureText('Scenery: ').width;
    for (const k of kinds) {
      ctx.fillStyle = AREA_KINDS[k].color; ctx.fillRect(x, y - sz + 2, sz, sz); x += sz + 4;
      ctx.fillStyle = '#111'; ctx.fillText(AREA_KINDS[k].label, x, y); x += ctx.measureText(AREA_KINDS[k].label).width + 14;
    }
  }
  legend.forEach((l, i) => ctx.fillText(l, pad, H - 40 + i * 20));
  return { height: H };
}

async function canvasPNG(draw: (ctx: CanvasRenderingContext2D) => { height: number }, width: number): Promise<{ png: Uint8Array; height: number; dataURL: string }> {
  const probe = document.createElement('canvas');
  probe.width = width; probe.height = 10;
  const { height } = draw(probe.getContext('2d')!);
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  draw(c.getContext('2d')!);
  const dataURL = c.toDataURL('image/jpeg', 0.9); // JPEG keeps the PDF small and fast to write
  const blob: Blob = await new Promise((res) => c.toBlob((b) => res(b!), 'image/png'));
  return { png: new Uint8Array(await blob.arrayBuffer()), height, dataURL };
}

export function assemblyPDF(dataURL: string, w: number, h: number, p: Project, out: BuildOutput): Uint8Array {
  const doc = new jsPDF({ orientation: w > h ? 'landscape' : 'portrait', unit: 'mm', format: 'a3' });
  const pw = doc.internal.pageSize.getWidth(), ph = doc.internal.pageSize.getHeight();
  const sc = Math.min((pw - 20) / w, (ph - 20) / h);
  doc.addImage(dataURL, 'JPEG', 10, 10, w * sc, h * sc);
  doc.addPage('a4', 'portrait');
  doc.setFontSize(14); doc.text(`${p.name}: parts and hardware`, 15, 18);
  doc.setFontSize(9);
  let y = 28;
  const line = (t: string) => { if (y > 280) { doc.addPage('a4', 'portrait'); y = 18; } doc.text(t, 15, y); y += 5; };
  for (const l of partsList(p, out).split('\n')) line(l);
  if ((p.areas ?? []).length) {
    const ratio = getCatalog(p.scale).ratio;
    y += 4; doc.setFontSize(12); line('Scenery plan'); doc.setFontSize(9);
    for (const a of p.areas) {
      const size = a.shape === 'path' ? `${(polylineLength(roadLine(a, ratio)) / 10).toFixed(0)} cm ${a.kind === 'river' ? 'river' : a.kind === 'trail' ? 'hiking path' : 'road'}, ${(corridor(a, ratio).left + corridor(a, ratio).right).toFixed(0)} mm wide` : `${(areaSize(a, ratio) / 100).toFixed(0)} cm²`;
      line(`${AREA_KINDS[a.kind].label}: ${a.name} (${size}${a.flatten ? ', levelled' : ''})${a.notes ? ` - ${a.notes.replace(/\s+/g, ' ')}` : ''}`);
    }
  }
  return new Uint8Array(doc.output('arraybuffer'));
}

/** 1:1 drilling template tiled over A4 (or Letter) pages, with overlap marks and a 100 mm scale bar. */
export function drillingTemplatePDF(p: Project, board: Board, out: BuildOutput, paper: 'a4' | 'letter' = 'a4'): Uint8Array | null {
  if (!out.fixings.length) return null;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: paper });
  const pw = doc.internal.pageSize.getWidth(), ph = doc.internal.pageSize.getHeight();
  const m = 12, ov = 10;
  const bb = bbox(board.rings[0]);
  const cw = pw - 2 * m - ov, chh = ph - 2 * m - ov - 10;
  const cols = Math.ceil((bb.maxX - bb.minX) / cw), rows = Math.ceil((bb.maxY - bb.minY) / chh);
  let first = true;
  for (let r = rows - 1; r >= 0; r--) for (let c = 0; c < cols; c++) {
    if (!first) doc.addPage(paper, 'portrait');
    first = false;
    const ox = bb.minX + c * cw, oy = bb.minY + r * chh;
    const X = (x: number) => m + (x - ox);
    const Y = (y: number) => ph - m - 10 - (y - oy);
    const inPage = (x: number, y: number) => X(x) >= m - 0.01 && X(x) <= pw - m + 0.01 && Y(y) >= m - 0.01 && Y(y) <= ph - m - 10 + 0.01;
    doc.setFontSize(8);
    doc.text(`${p.name}: drilling template, page column ${c + 1} of ${cols}, row ${r + 1} of ${rows} (from the SW corner). Print at 100% (no scaling).`, m, m - 4);
    // overlap guides
    doc.setDrawColor(150); doc.setLineDashPattern([2, 2], 0);
    doc.line(pw - m - ov, m, pw - m - ov, ph - m - 10);
    doc.line(m, m + ov, pw - m, m + ov);
    doc.setLineDashPattern([], 0);
    // board outline and seams, clipped by the drawing area
    doc.setDrawColor(0); doc.setLineWidth(0.4);
    for (const ring of board.rings) segs(ring, true);
    doc.setDrawColor(120); doc.setLineWidth(0.2);
    for (const t of out.tiling.tiles) for (const ring of t.rings) segs(ring, true);
    function segs(ring: Polygon, closed: boolean) {
      for (let k = 0; k < ring.length - (closed ? 0 : 1); k++) {
        const a = ring[k], b = ring[(k + 1) % ring.length];
        if (inPage(a[0], a[1]) || inPage(b[0], b[1])) doc.line(X(a[0]), Y(a[1]), X(b[0]), Y(b[1]));
      }
    }
    // holes
    doc.setLineWidth(0.25);
    for (const f of out.fixings) {
      const [x, y] = f.p;
      if (!inPage(x, y)) continue;
      doc.setDrawColor(f.fromBoard ? 120 : 200, 0, 0);
      doc.circle(X(x), Y(y), 2.5);
      doc.line(X(x) - 5, Y(y), X(x) + 5, Y(y));
      doc.line(X(x), Y(y) - 5, X(x), Y(y) + 5);
      doc.setFontSize(6);
      doc.text(`${f.tile}${f.fromBoard ? ' (existing)' : ''}`, X(x) + 3, Y(y) - 3);
    }
    // scale bar
    doc.setDrawColor(0); doc.setLineWidth(0.5);
    doc.line(m, ph - m - 3, m + 100, ph - m - 3);
    doc.line(m, ph - m - 5, m, ph - m - 1); doc.line(m + 100, ph - m - 5, m + 100, ph - m - 1);
    doc.setFontSize(7); doc.text('100 mm: check this with a ruler', m + 102, ph - m - 2);
  }
  return new Uint8Array(doc.output('arraybuffer'));
}

export async function exportZip(p: Project, board: Board, out: BuildOutput, assets: Assets, paper: 'a4' | 'letter' = 'a4'): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_');
  const folder = (part: Part) => (part.kind === 'tile' || part.kind === 'layer' ? 'tiles' : part.kind === 'lid' ? 'lids' : part.kind === 'template' ? 'drill-template' : part.kind === 'bridge' ? 'bridges' : 'parts');
  for (const part of out.parts) {
    const name = `${folder(part)}/${safe(part.name)}${part.qty > 1 ? `_x${part.qty}` : ''}`;
    if (p.exportFormat === 'stl') files[`${name}.stl`] = writeSTL(part.mesh, part.name);
    else files[`${name}.3mf`] = write3MF([{ name: part.name, mesh: part.mesh }]);
  }
  const map = await canvasPNG((ctx) => drawAssemblyMap(ctx, p, board, out, { width: 2400 }), 2400);
  files['assembly-map.png'] = map.png;
  files['assembly-map.pdf'] = assemblyPDF(map.dataURL, 2400, map.height, p, out);
  const tpl = drillingTemplatePDF(p, board, out, paper);
  if (tpl) files['drilling-template.pdf'] = tpl;
  files['parts-list.csv'] = strToU8(partsList(p, out));
  files[`${safe(p.name)}.landscape`] = saveLandscape(p, assets);
  return new Promise((res, rej) => zip(files, { level: 6 }, (err, data) => (err ? rej(err) : res(data))));
}

/** Zip of the two test-fit strips (plus printed pins if any) and a checklist. */
export async function exportTestZip(p: Project, out: BuildOutput): Promise<Uint8Array> {
  const t = out.testFit!;
  const files: Record<string, Uint8Array> = {};
  for (const part of out.parts) {
    const name = `${part.name}${part.qty > 1 ? `_x${part.qty}` : ''}`;
    if (p.exportFormat === 'stl') files[`${name}.stl`] = writeSTL(part.mesh, part.name);
    else files[`${name}.3mf`] = write3MF([{ name: part.name, mesh: part.mesh }]);
  }
  const joint = p.joints.style === 'none' ? 'no joints' : `${out.joints.length} ${p.joints.style} joint(s)`;
  const lines = [
    `Test fit: tiles ${t.a} and ${t.b}`,
    '',
    `Two strips, each up to ${t.depth.toFixed(0)} mm wide, along the ${t.seamLength.toFixed(0)} mm edge the tiles share.`,
    t.capZ !== null ? `Cut off at ${t.capZ.toFixed(1)} mm above the board, so they print quickly.` : 'Full height.',
    `Printed solid, with the same tolerances, track seat, wire holes and ${joint} as the real tiles.`,
    '',
    'Check:',
    '- The strips butt together flat, with the seam gap you expect.',
    '- The joints go together: pins slide in, magnets attract (see the assembly map for poles), puzzle tabs fit.',
    '- Kato roadbed drops into the seat snugly and sits level across the seam, and rail joiners line up.',
    '- If the seat is too tight or too loose, adjust "Seat fit tolerance" (Fit tab); for joints, adjust their clearance (Finalize tab).',
    '',
    ...out.hardware.map((h) => `Hardware: ${h.qty} × ${h.item}`),
    ...out.warnings.map((w) => `Warning: ${w}`),
  ];
  files['README.txt'] = strToU8(lines.join('\n') + '\n');
  return new Promise((res, rej) => zip(files, { level: 6 }, (err, data) => (err ? rej(err) : res(data))));
}
