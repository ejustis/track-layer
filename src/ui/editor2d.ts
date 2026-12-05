import type { App } from './state';
import { Vec2, Pose, dist, uid, normAngle, distToSegment } from '../core';
import { worldPieces, connectivity, placeAt, WorldPiece, PlacedPiece, checkLayout, inventoryReport } from '../track/layout';
import { sampleSeg, pieceGeom, snapTransform, applyPose, segLength } from '../track/geometry';
import { gridRange, BrushKind, sample, HeightGrid } from '../terrain/heightgrid';
import { time } from '../perf';
import type { TurnoutDef } from '../catalog/catalog';
import { modelFootprint, pruneLibrary } from './modelutil';
import { insideTunnel, insideBridge, bridgeCorners, levelsFor, bridgeSettings, BridgeObject } from '../terrain/fit';
import { trackBridges, roadBridgesStyled, StyledBridge, cumLength, frameAt, STYLE_NAMES } from '../pipeline/bridgestyles';
import { riseOnPath } from '../terrain/grade';
import { Primitive, primitiveOutline, isLandform, signedArea, hasRoute, drawnLine } from '../scenery/areas';
import { landformOf } from '../scenery/landforms';
import { desertColour } from './theme';
import { AreaKind, AREA_KINDS, newArea, dedupeIndices, corridor, offsetPolyline, labelPoint, areaOutline, roadLine, areaPath, isRoad, isRiver, isTrail, trailEdges, trailWidthDefault, riverWidthDefault, projectOnPolyline, pointAlong } from '../scenery/areas';
import { Handle, handleAt, bezierPath, bezierSegments, simplifyClosed } from '../scenery/curves';
import { nearestOnRoads, roadJunctions } from '../scenery/junctions';
import { areaIssues, AreaIssue } from '../scenery/checks';
import { riverOf, fallShape } from '../scenery/flatten';

export type Tool = 'select' | 'place' | 'measure' | 'brush' | 'tunnel' | 'bridge' | 'area';

export class Editor2D {
  canvas = document.createElement('canvas');
  ctx = this.canvas.getContext('2d')!;
  tool: Tool = 'select';
  armed: string | null = null;     // piece id to place
  ghostEnd = 0;
  ghostMirror = false;
  ghostRot = 0;
  brush: { kind: BrushKind; radius: number; strength: number } = { kind: 'raise', radius: 40, strength: 1 };
  /** Area tool: the kind being drawn, road lanes, and the points placed so far. */
  areaKind: AreaKind = 'building';
  areaLanes: 1 | 2 = 2;
  /**
   * How a plot is drawn: 'auto' (a dragged rectangle, or freehand for curved kinds), or a rectangle or
   * ellipse to size. Any size set here is fixed; the rest comes from the drag. With every size set, a
   * click places the shape centred there.
   */
  areaShape: 'auto' | 'rect' | 'ellipse' = 'auto';
  shapeSize: { w?: number; l?: number; radius?: number; corner?: number; rot?: number } = {};
  draft: Vec2[] | null = null;
  /** Bézier handles pulled out while drawing a curve (pen tool), one per draft point. */
  draftHandles: Handle[] = [];
  /** Tunnel points where the preview train doesn't fit the bore (from the Preview tab's check). */
  tightPoints: () => Vec2[] = () => [];
  private issues: { key: string; list: AreaIssue[] } | null = null;
  private cx = 0; private cy = 0; private scale = 0.5;
  private mouse: Vec2 = [0, 0];
  private drag: null | { mode: 'pan' | 'move' | 'measure' | 'brush' | 'rect' | 'prim' | 'vertex' | 'pen' | 'lasso' | 'handle'; start: Vec2; last: Vec2; ids?: string[]; model?: string; tunnel?: string; bridge?: string; area?: string; vi?: number; which?: 0 | 1; at?: Vec2; trail?: Vec2[]; moved?: boolean } = null;
  private img: { canvas: HTMLCanvasElement; data: ImageData; grid: HeightGrid; version: number; step: number; min: number; span: number; nx: number; ny: number } | null = null;
  private chk: { version: number; result: ReturnType<typeof checkLayout> } | null = null;
  measure: { a: Vec2; b: Vec2 } | null = null;
  onReadout: (s: string) => void = () => {};
  private fitted = false;
  private userMoved = false;

  constructor(private app: App, private host: HTMLElement) {
    host.appendChild(this.canvas);
    new ResizeObserver(() => this.resize()).observe(host);
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onUp(e));
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('dblclick', (e) => this.onDouble(e));
    this.canvas.tabIndex = 0;
    this.canvas.addEventListener('keydown', (e) => this.onKey(e));
    app.on((k) => {
      if (k.has('project') || k.has('board')) this.fitted = false;
      this.draw();
    });
    window.addEventListener('themechange', () => this.draw());
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, r.width * dpr); this.canvas.height = Math.max(1, r.height * dpr);
    if (!this.userMoved) this.fitted = false;
    this.draw();
  }

  fit() {
    const { w, l } = this.app.boardSize();
    const W = this.canvas.width, H = this.canvas.height;
    if (W < 50 || H < 50) return;
    this.scale = Math.min(W / (w * 1.1), H / (l * 1.1));
    this.cx = w / 2; this.cy = l / 2; this.fitted = true; this.userMoved = false;
  }

  /** Centre the plan on a stretch of the board (min and max corners, mm), zoomed so it fills about half the view. */
  zoomTo(min: Vec2, max: Vec2) {
    const W = this.canvas.width, H = this.canvas.height;
    if (W < 50 || H < 50) return;
    const w = Math.max(60, max[0] - min[0]), l = Math.max(60, max[1] - min[1]);
    this.scale = Math.min(W / (w * 2), H / (l * 2));
    this.cx = (min[0] + max[0]) / 2; this.cy = (min[1] + max[1]) / 2;
    this.fitted = true; this.userMoved = true;
    this.draw();
  }

  toScreen(p: Vec2): Vec2 { return [(p[0] - this.cx) * this.scale + this.canvas.width / 2, (this.cy - p[1]) * this.scale + this.canvas.height / 2]; }
  toWorld(s: Vec2): Vec2 { return [(s[0] - this.canvas.width / 2) / this.scale + this.cx, this.cy - (s[1] - this.canvas.height / 2) / this.scale]; }
  private evPt(e: PointerEvent | WheelEvent): Vec2 { const r = this.canvas.getBoundingClientRect(); const d = window.devicePixelRatio || 1; return [(e.clientX - r.left) * d, (e.clientY - r.top) * d]; }

  setTool(t: Tool) { this.tool = t; if (t !== 'place') this.armed = null; if (t !== 'area') { this.draft = null; this.draftHandles = []; } this.measure = t === 'measure' ? this.measure : null; this.canvas.focus(); this.app.changed(['selection']); }

  /** Start drawing areas of one kind (roads: with the given number of lanes). */
  armArea(kind: AreaKind, lanes: 1 | 2 = this.areaLanes) {
    this.areaKind = kind; this.areaLanes = lanes; this.draft = null; this.draftHandles = []; this.setTool('area');
    const k = AREA_KINDS[kind];
    this.app.setStatus(kind === 'river'
      ? 'Click along the river; drag as you click to bend it. It flows downhill from whichever end is higher. Double-click or Enter to finish, Esc cancels.'
      : k.shape === 'path'
      ? 'Click along the road; drag as you click to bend it. Double-click or Enter to finish, Backspace removes the last point, Esc cancels.'
      : k.curve ? 'Drag to sketch the outline freehand, or click points (drag as you click to bend the curve) and click the first point to close it.'
        : 'Drag a rectangle, or click the corners one by one and double-click (or click the first corner) to finish.');
  }
  arm(piece: string) { this.armed = piece; this.tool = 'place'; this.ghostEnd = 0; this.ghostMirror = false; this.ghostRot = 0; this.canvas.focus(); this.app.changed(['selection']); }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const s = this.evPt(e), w = this.toWorld(s);
    this.userMoved = true;
    this.scale *= Math.exp(-e.deltaY * 0.0015);
    this.scale = Math.min(20, Math.max(0.02, this.scale));
    const w2 = this.toWorld(s);
    this.cx += w[0] - w2[0]; this.cy += w[1] - w2[1];
    this.draw();
  }

  /** Ghost placement: snap to the nearest open end within reach, else free at the cursor. */
  ghost(): { pp: PlacedPiece; snapped: boolean } | null {
    if (!this.armed) return null;
    const app = this.app, cat = app.cat;
    const def = cat.pieces[this.armed]; if (!def) return null;
    const wps = worldPieces(cat, app.project.layout);
    const { open } = connectivity(wps);
    let best: Pose | null = null, bd = 80;
    for (const o of open) { const d = dist(this.mouse, [o.pose.x, o.pose.y]); if (d < bd) { bd = d; best = o.pose; } }
    const nEnds = pieceGeom(def, this.ghostMirror).ends.length;
    const localEnd = this.ghostEnd % nEnds;
    if (best) return { pp: placeAt(cat, this.armed, best, localEnd, this.ghostMirror), snapped: true };
    const pp = placeAt(cat, this.armed, { x: this.mouse[0], y: this.mouse[1], h: this.ghostRot + 180 }, localEnd, this.ghostMirror);
    return { pp, snapped: false };
  }

  private hitPiece(p: Vec2): WorldPiece | null {
    const wps = worldPieces(this.app.cat, this.app.project.layout);
    const w = this.app.cat.constants.roadbedWidth;
    let best: WorldPiece | null = null, bd = w / 2 + 4 / this.scale;
    for (const wp of wps) for (const s of wp.paths) {
      const pts = sampleSeg(s, 4);
      for (let k = 0; k + 1 < pts.length; k++) {
        const d = distToSegment(p, [pts[k].x, pts[k].y], [pts[k + 1].x, pts[k + 1].y]);
        if (d < bd) { bd = d; best = wp; }
      }
    }
    return best;
  }

  private hitModel(p: Vec2): string | null {
    for (const m of [...this.app.project.models.placed].reverse()) {
      const fp = modelFootprint(this.app, m);
      if (fp && pointInPoly(p, fp)) return m.id;
    }
    return null;
  }

  private hitTunnel(p: Vec2): string | null {
    const t = [...this.app.project.tunnels].reverse().find((x) => insideTunnel(x, p[0], p[1]) <= 1);
    return t?.id ?? null;
  }

  private hitBridge(p: Vec2): string | null {
    const b = [...(this.app.project.bridges ?? [])].reverse().find((x) => insideBridge(x, p[0], p[1]) <= 1);
    return b?.id ?? null;
  }

  /**
   * Drop a bridge centred on the nearest track, road or hiking path (along it), or at the click if
   * there's none close by. A bridge dropped on a road or path carries it (and the road runs straight
   * across it); one dropped on the track carries the track.
   */
  placeBridge(p: Vec2) {
    let best: Pose | null = null, bd = 120;
    for (const wp of worldPieces(this.app.cat, this.app.project.layout)) for (const s of wp.paths) for (const q of sampleSeg(s, 3)) {
      const d = dist(p, [q.x, q.y]); if (d < bd) { bd = d; best = q; }
    }
    const cat = this.app.cat, lv = levelsFor(cat, this.app.project.fit), ho = cat.scale === 'HO';
    // a road or path nearer than the track (within its own half-width counts as on it)
    let road: { id: string; name: string; at: Vec2; h: number; width: number; trail: boolean } | null = null;
    let rd = bd;
    for (const a of this.app.project.areas) {
      if (!isRoad(a) || a.pts.length < 2) continue;
      const line = roadLine(a, cat.ratio), c = corridor(a, cat.ratio), pr = projectOnPolyline(line, p[0], p[1]);
      const d = Math.max(0, Math.sqrt(pr.d2) - Math.max(c.left, c.right));
      if (pr.beyond > 0 || d >= rd) continue;
      const along = pointAlong(line), q = along(pr.s), q0 = along(Math.max(0, pr.s - 2)), q1 = along(pr.s + 2);
      rd = d;
      road = { id: a.id, name: a.name, at: q, h: (Math.atan2(q1[1] - q0[1], q1[0] - q0[0]) * 180) / Math.PI, width: c.left + c.right, trail: isTrail(a) };
    }
    const b: BridgeObject = road
      ? { id: uid('brg'), x: road.at[0], y: road.at[1], rot: road.h, length: road.trail ? (ho ? 110 : 60) : (ho ? 160 : 90), width: Math.round(road.width + (ho ? 16 : 10)), road: road.id }
      : { id: uid('brg'), x: best ? best.x : p[0], y: best ? best.y : p[1], rot: best ? best.h : 0, length: ho ? 220 : 120, width: Math.round(2 * lv.deckHalfWidth + (ho ? 40 : 24)) };
    this.app.edit(['settings'], (pr) => { (pr.bridges ??= []).push(b); });
    this.app.select({ kind: 'bridge', id: b.id });
    this.tool = 'select';
    this.app.setStatus(road ? `Bridge placed on ${road.name}. It runs straight across, and the ground under it is cut below the deck.`
      : best ? 'Bridge placed over the track. The ground under it is cut below the deck.' : 'Bridge placed (no track, road or path nearby: move it over one)');
  }

  /** Default tunnel size: wide enough for the bore, lid and some mountain either side. */
  tunnelDefaults() {
    const cat = this.app.cat, lv = levelsFor(cat, this.app.project.fit);
    const ho = cat.scale === 'HO';
    return { length: ho ? 450 : 250, width: Math.round(2 * (lv.boreHalfWidth + this.app.project.lids.margin + (ho ? 40 : 25))) };
  }

  /** Drop a tunnel centred on the nearest track (aligned with it), or at the click if there's no track close by. */
  placeTunnel(p: Vec2) {
    let best: Pose | null = null, bd = 120;
    for (const wp of worldPieces(this.app.cat, this.app.project.layout)) for (const s of wp.paths) for (const q of sampleSeg(s, 3)) {
      const d = dist(p, [q.x, q.y]); if (d < bd) { bd = d; best = q; }
    }
    const { length, width } = this.tunnelDefaults();
    const t = { id: uid('tun'), x: best ? best.x : p[0], y: best ? best.y : p[1], rot: best ? best.h : 0, length, width };
    this.app.edit(['settings'], (pr) => pr.tunnels.push(t));
    this.app.select({ kind: 'tunnel', id: t.id });
    this.tool = 'select';
    this.app.setStatus(best ? 'Tunnel placed over the track. Preview the fit to see the mountain.' : 'Tunnel placed (no track nearby: move it over the track)');
  }

  /** Points the measure tool snaps to: track ends, board vertices, tile seam corners. */
  /**
   * Snap target for a point being placed. With `forRoad`, other roads come first: their ends (to
   * join them), then anywhere along their centre lines (for a T-junction); a road drawn across
   * another makes a crossroads by itself.
   */
  private snapPoint(p: Vec2, excludeArea?: string, forRoad = false): Vec2 {
    if (forRoad) {
      const r = 10 / this.scale * (window.devicePixelRatio || 1) / 1.25;
      let best: Vec2 | null = null, bd = r;
      for (const a of this.app.project.areas) {
        if (!isRoad(a) || a.id === excludeArea || a.pts.length < 2) continue;
        for (const e of [a.pts[0], a.pts[a.pts.length - 1]]) { const d = dist(p, e); if (d < bd) { bd = d; best = e; } }
      }
      if (best) return [best[0], best[1]];
      const on = nearestOnRoads(this.app.project.areas, p, r, this.app.cat.ratio, excludeArea);
      if (on) return on;
    }
    const cands: Vec2[] = [];
    for (const wp of worldPieces(this.app.cat, this.app.project.layout)) {
      for (const e of wp.ends) cands.push([e.x, e.y]);
      for (const s of wp.paths) for (const q of sampleSeg(s, 10)) cands.push([q.x, q.y]);
    }
    for (const r of this.app.board.rings) cands.push(...r);
    for (const a of this.app.project.areas) if (a.id !== excludeArea) cands.push(...a.pts);
    const t = this.app.preview?.tiling;
    if (t) for (const tile of t.tiles) for (const r of tile.rings) cands.push(...r);
    let best = p, bd = 8 / this.scale;
    for (const c of cands) { const d = dist(p, c); if (d < bd) { bd = d; best = c; } }
    return best;
  }

  private connectedGroup(id: string): string[] {
    const wps = worldPieces(this.app.cat, this.app.project.layout);
    const idx = wps.findIndex((w) => w.placed.id === id);
    const { links } = connectivity(wps);
    const seen = new Set([idx]); const stack = [idx];
    while (stack.length) { const n = stack.pop()!; for (const [a, b] of links) { const o = a.piece === n ? b.piece : b.piece === n ? a.piece : -1; if (o >= 0 && !seen.has(o)) { seen.add(o); stack.push(o); } } }
    return [...seen].map((i) => wps[i].placed.id);
  }

  private onDown(e: PointerEvent) {
    this.canvas.setPointerCapture(e.pointerId);
    this.canvas.focus();
    const s = this.evPt(e), p = this.toWorld(s);
    this.mouse = p;
    if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) { this.drag = { mode: 'pan', start: s, last: s }; return; }
    if (this.tool === 'place' && this.armed) {
      const g = this.ghost();
      if (g) {
        this.app.edit(['layout'], (pr) => pr.layout.pieces.push({ ...g.pp, pinned: true }));
        const msg = g.snapped ? 'Placed and joined' : 'Placed (not joined)';
        const row = inventoryReport(this.app.cat, this.app.project.layout, this.app.project.inventory).rows.find((r) => r.piece === g.pp.piece);
        const short = row && row.short > 0 ? (row.owned ? ` — you own only ${row.owned} ${g.pp.piece}` : ` — ${g.pp.piece} isn't in your inventory`) : '';
        this.app.setStatus(msg + short);
      }
      return;
    }
    if (this.tool === 'tunnel') { this.placeTunnel(p); return; }
    if (this.tool === 'bridge') { this.placeBridge(p); return; }
    if (this.tool === 'area') { this.areaDown(s, p); return; }
    if (this.tool === 'measure') { const a = this.snapPoint(p); this.measure = { a, b: a }; this.drag = { mode: 'measure', start: s, last: s }; return; }
    if (this.tool === 'brush') { this.drag = { mode: 'brush', start: s, last: s }; this.app.beginStroke(); this.paint(p); return; }
    // select: a selected area's curve handles and corner points come first
    const hh = this.hitHandle(s);
    if (hh) { this.drag = { mode: 'handle', start: s, last: s, area: hh.area, vi: hh.vi, which: hh.which }; return; }
    const vh = this.hitVertex(s);
    if (vh) { this.drag = { mode: 'vertex', start: s, last: s, area: vh.area, vi: vh.vi }; return; }
    const mid = this.hitModel(p);
    const hp = mid ? null : this.hitPiece(p);
    if (hp) {
      this.app.select({ kind: 'piece', id: hp.placed.id });
      this.drag = { mode: 'move', start: s, last: s, ids: this.connectedGroup(hp.placed.id) };
    } else if (mid) {
      this.app.select({ kind: 'model', id: mid });
      this.drag = { mode: 'move', start: s, last: s, model: mid };
    } else if (this.hitBridge(p)) {
      const bid = this.hitBridge(p)!;
      this.app.select({ kind: 'bridge', id: bid });
      this.drag = { mode: 'move', start: s, last: s, bridge: bid };
    } else if (this.hitTunnel(p)) {
      const tid = this.hitTunnel(p)!;
      this.app.select({ kind: 'tunnel', id: tid });
      this.drag = { mode: 'move', start: s, last: s, tunnel: tid };
    } else if (this.hitArea(p)) {
      const aid = this.hitArea(p)!;
      this.app.select({ kind: 'area', id: aid });
      this.drag = { mode: 'move', start: s, last: s, area: aid };
    } else {
      this.app.select(null);
      this.drag = { mode: 'pan', start: s, last: s };
    }
  }

  private onMove(e: PointerEvent) {
    const s = this.evPt(e), p = this.toWorld(s);
    this.mouse = p;
    // (a warning's badge names it on hover)
    const tip = this.drag ? null : this.warningAt(s[0], s[1]);
    if ((tip ?? '') !== this.canvas.title) this.canvas.title = tip ?? '';
    const d = this.drag;
    if (d?.mode === 'brush') { this.paint(p); return; } // redraw happens on the app's change notification
    if (d?.mode === 'pan') { this.userMoved = true; this.cx -= (s[0] - d.last[0]) / this.scale; this.cy += (s[1] - d.last[1]) / this.scale; d.last = s; }
    else if (d?.mode === 'move') {
      const dx = (s[0] - d.last[0]) / this.scale, dy = -(s[1] - d.last[1]) / this.scale;
      if (Math.hypot(s[0] - d.start[0], s[1] - d.start[1]) > 4 || d.moved) {
        this.app.edit(d.ids ? ['layout'] : d.tunnel || d.bridge ? ['settings'] : d.area ? ['areas'] : ['models'], (pr) => {
          if (d.bridge) { const b = pr.bridges.find((x) => x.id === d.bridge); if (b) { b.x += dx; b.y += dy; } }
          if (d.area) { const a = pr.areas.find((x) => x.id === d.area); if (a) { a.pts = a.pts.map(([x, y]) => [x + dx, y + dy] as Vec2); if (a.prim) { a.prim.cx += dx; a.prim.cy += dy; } } }
          if (d.tunnel) { const t = pr.tunnels.find((x) => x.id === d.tunnel); if (t) { t.x += dx; t.y += dy; } }
          if (d.ids) for (const pc of pr.layout.pieces) { if (d.ids.includes(pc.id)) { pc.x += dx; pc.y += dy; } }
          if (d.model) { const m = pr.models.placed.find((mm) => mm.id === d.model); if (m) { m.pos[0] += dx; m.pos[1] += dy; } }
        }, !d.moved);
        d.moved = true;
      }
      d.last = s;
    } else if (d?.mode === 'measure' && this.measure) { this.measure.b = this.snapPoint(p); }
    else if (d?.mode === 'rect' || d?.mode === 'prim') { if (Math.hypot(s[0] - d.start[0], s[1] - d.start[1]) > 4) d.moved = true; }
    else if (d?.mode === 'lasso' && d.trail) {
      if (Math.hypot(s[0] - d.start[0], s[1] - d.start[1]) > 6) d.moved = true;
      const last = d.trail[d.trail.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 3 / this.scale) d.trail.push(p);
    } else if (d?.mode === 'pen' && this.draft && d.vi !== undefined) {
      if (Math.hypot(s[0] - d.start[0], s[1] - d.start[1]) > 4 || d.moved) {
        const pt = this.draft[d.vi], o: Vec2 = [p[0] - pt[0], p[1] - pt[1]];
        this.draftHandles[d.vi] = [[-o[0], -o[1]], o];
        d.moved = true;
      }
    } else if (d?.mode === 'handle' && d.area !== undefined && d.vi !== undefined && d.which !== undefined) {
      if (Math.hypot(s[0] - d.start[0], s[1] - d.start[1]) > 2 || d.moved) {
        const vi = d.vi, which = d.which, free = e.altKey;
        this.app.edit(['areas'], (pr) => {
          const a = pr.areas.find((x) => x.id === d.area); if (!a) return;
          const closed = a.shape === 'polygon', pt = a.pts[vi];
          const h = handleAt(a.pts, a.handles, vi, closed).map((v) => [v[0], v[1]] as Vec2) as [Vec2, Vec2];
          const v: Vec2 = [p[0] - pt[0], p[1] - pt[1]];
          h[which] = v;
          if (!free) { // keep the curve smooth through the point: the other handle stays opposite
            const o = h[1 - which], L = Math.hypot(o[0], o[1]) || Math.hypot(v[0], v[1]), V = Math.hypot(v[0], v[1]) || 1;
            h[1 - which] = [-v[0] / V * L, -v[1] / V * L];
          }
          a.handles = a.pts.map((_, k) => a.handles?.[k] ?? null);
          a.handles[vi] = h;
        }, !d.moved);
        d.moved = true;
      }
    }
    else if (d?.mode === 'vertex' && d.area !== undefined && d.vi !== undefined) {
      if (Math.hypot(s[0] - d.start[0], s[1] - d.start[1]) > 2 || d.moved) {
        const road = this.app.project.areas.find((x) => x.id === d.area);
        const q = this.snapPoint(p, d.area, !!road && isRoad(road) && (d.vi === 0 || d.vi === (this.app.project.areas.find((x) => x.id === d.area)?.pts.length ?? 0) - 1));
        this.app.edit(['areas'], (pr) => { const a = pr.areas.find((x) => x.id === d.area); if (a) { a.pts[d.vi!] = q; a.prim = undefined; } }, !d.moved);
        d.moved = true;
      }
    }
    this.updateReadout();
    this.draw();
  }

  private onUp(e: PointerEvent) {
    const d = this.drag;
    if (d?.mode === 'lasso' && d.at) {
      const tr = d.trail ?? [];
      let L = 0; for (let i = 1; i < tr.length; i++) L += Math.hypot(tr[i][0] - tr[i - 1][0], tr[i][1] - tr[i - 1][1]);
      if (d.moved && L * this.scale > 40) this.commitArea(simplifyClosed(tr, Math.max(0.8, 2.5 / this.scale)));
      else { this.draft = [d.at]; this.draftHandles = [null]; } // a click: place points one by one
    }
    if (d?.mode === 'prim' && d.at) {
      const pr = this.primFromDrag(d.at, this.snapPoint(this.mouse));
      if (d.moved && pr.prim.w > 0.5 && pr.prim.l > 0.5) this.commitPrimitive(pr.prim);
      else this.app.setStatus('Drag out the shape, or set its width and height (or radius) in the Scenery tab and click to place it.');
    }
    if (d?.mode === 'rect' && d.at) {
      if (d.moved) {
        const b = this.snapPoint(this.mouse), a = d.at;
        this.commitArea([a, [b[0], a[1]], b, [a[0], b[1]]]);
      } else this.draft = [d.at]; // a click: start a shape point by point
    }
    if (this.drag?.mode === 'move' && this.drag.moved && this.drag.ids) this.snapGroup(this.drag.ids);
    if (this.drag?.mode === 'brush') this.app.endStroke();
    this.drag = null;
    this.canvas.releasePointerCapture(e.pointerId);
    this.draw();
  }

  /** After dragging a group, snap it onto a nearby open end of another group if one is close. */
  private snapGroup(ids: string[]) {
    const cat = this.app.cat;
    const wps = worldPieces(cat, this.app.project.layout);
    const { open } = connectivity(wps);
    const mine = open.filter((o) => ids.includes(wps[o.piece].placed.id));
    const other = open.filter((o) => !ids.includes(wps[o.piece].placed.id));
    let best: { a: Pose; b: Pose } | null = null, bd = 25;
    for (const a of mine) for (const b of other) {
      const d = dist([a.pose.x, a.pose.y], [b.pose.x, b.pose.y]);
      if (d < bd && Math.abs(normAngle(a.pose.h - b.pose.h - 180)) < 20) { bd = d; best = { a: a.pose, b: b.pose }; }
    }
    if (!best) return;
    const t = snapTransform({ x: best.a.x, y: best.a.y, h: best.a.h }, best.b);
    this.app.edit(['layout'], (pr) => {
      for (const pc of pr.layout.pieces) if (ids.includes(pc.id)) {
        const np = applyPose({ x: t.x, y: t.y, rot: t.rot }, { x: pc.x, y: pc.y, h: pc.rot });
        pc.x = np.x; pc.y = np.y; pc.rot = np.h;
      }
    }, false);
    this.app.setStatus('Snapped together');
  }

  private paint(p: Vec2) {
    const b = this.brush;
    this.app.strokeAt(b.kind, p[0], p[1], b.radius, b.strength);
  }

  // ---------- scenery areas ----------

  /**
   * Area tool press. Straight-sided kinds: drag a rectangle, or click to start a shape point by point.
   * Curved kinds: drag to sketch freehand, or click points; dragging as you click pulls out the
   * point's Bézier handles (like a pen tool). Roads always add points.
   */
  private areaDown(s: Vec2, p: Vec2) {
    const q = this.snapPoint(p, undefined, this.areaKind === 'road' || this.areaKind === 'trail');
    const k = AREA_KINDS[this.areaKind];
    if (k.shape === 'polygon' && !this.draft && this.areaShape !== 'auto') {
      const full = this.primFromDrag(q, q);
      if (full.fixed) { this.commitPrimitive(full.prim); return; }
      this.drag = { mode: 'prim', start: s, last: s, at: q };
      return;
    }
    if (k.shape === 'polygon' && !this.draft) {
      this.drag = k.curve ? { mode: 'lasso', start: s, last: s, at: q, trail: [p] } : { mode: 'rect', start: s, last: s, at: q };
      return;
    }
    if (k.shape === 'polygon' && this.draft && this.draft.length >= 3) {
      const f = this.toScreen(this.draft[0]);
      if (Math.hypot(f[0] - s[0], f[1] - s[1]) < 10 * (window.devicePixelRatio || 1)) { this.commitArea(this.draft, this.draftHandles); return; }
    }
    (this.draft ??= []).push(q);
    this.draftHandles.push(null);
    if (k.curve) this.drag = { mode: 'pen', start: s, last: s, vi: this.draft.length - 1 };
    this.draw();
  }

  /**
   * The primitive a drag from `a` to `b` makes: a rectangle from corner to corner, or an ellipse from
   * its centre out (a circle when the radius is set). Fixed sizes win over the drag; `fixed` when
   * every size is set (a click places it, centred on `a`).
   */
  primFromDrag(a: Vec2, b: Vec2): { prim: Primitive; fixed: boolean } {
    const z = this.shapeSize, rot = z.rot ?? 0, ell = this.areaShape === 'ellipse';
    const c = Math.cos((rot * Math.PI) / 180), sn = Math.sin((rot * Math.PI) / 180);
    // the drag in the shape's own frame
    const du = (b[0] - a[0]) * c + (b[1] - a[1]) * sn, dv = -(b[0] - a[0]) * sn + (b[1] - a[1]) * c;
    let w: number, l: number;
    if (ell) {
      const r = z.radius;
      w = r !== undefined ? 2 * r : z.w ?? 2 * Math.abs(du);
      l = r !== undefined ? 2 * r : z.l ?? 2 * Math.abs(dv);
      const fixed = r !== undefined || (z.w !== undefined && z.l !== undefined);
      return { prim: { type: 'ellipse', cx: a[0], cy: a[1], w, l, rot }, fixed };
    }
    w = z.w ?? Math.abs(du); l = z.l ?? Math.abs(dv);
    const fixed = z.w !== undefined && z.l !== undefined;
    if (fixed) return { prim: { type: 'rect', cx: a[0], cy: a[1], w, l, rot, radius: z.corner }, fixed };
    // from the corner pressed, towards the drag
    const su = Math.sign(du) || 1, sv = Math.sign(dv) || 1, mu = (su * w) / 2, mv = (sv * l) / 2;
    return { prim: { type: 'rect', cx: a[0] + mu * c - mv * sn, cy: a[1] + mu * sn + mv * c, w, l, rot, radius: z.corner }, fixed };
  }

  /** Add a rectangle or ellipse drawn to size. */
  commitPrimitive(prim: Primitive) {
    const app = this.app, kind = this.areaKind;
    const a = newArea(uid('area'), kind, primitiveOutline(prim), app.cat.ratio, app.project.areas.filter((x) => x.kind === kind).length + 1, this.areaLanes);
    a.curve = undefined; a.prim = prim;
    this.draft = null; this.draftHandles = [];
    app.edit(['areas'], (q) => q.areas.push(a));
    app.select({ kind: 'area', id: a.id });
    app.setStatus(`${a.name} added: ${prim.type === 'ellipse' ? (Math.abs(prim.w - prim.l) < 0.05 ? `circle, radius ${(prim.w / 2).toFixed(0)} mm` : `ellipse ${prim.w.toFixed(0)} × ${prim.l.toFixed(0)} mm`) : `${prim.w.toFixed(0)} × ${prim.l.toFixed(0)} mm`}. Change its size in the Scenery tab.`);
  }

  /** Add the drawn area (if it has enough points) and select it; the tool stays armed for the next one. */
  commitArea(raw: Vec2[], handles?: Handle[]) {
    const kind = this.areaKind, shape = AREA_KINDS[kind].shape;
    const keep = dedupeIndices(raw, 0.5);
    const pts = keep.map((i) => raw[i]);
    const hs = handles ? keep.map((i) => handles[i] ?? null) : [];
    this.draft = null; this.draftHandles = [];
    if (pts.length < (shape === 'path' ? 2 : 3)) { this.app.setStatus(shape === 'path' ? `A ${kind === 'river' ? 'river' : 'road'} needs at least two points` : 'A shape needs at least three corners'); this.draw(); return; }
    const app = this.app;
    const a = newArea(uid('area'), kind, pts, app.cat.ratio, app.project.areas.filter((x) => x.kind === kind).length + 1, this.areaLanes);
    if (hs.some(Boolean)) a.handles = hs;
    app.edit(['areas'], (q) => q.areas.push(a));
    app.select({ kind: 'area', id: a.id });
    app.setStatus(`${a.name} added. Keep drawing, or press Esc to stop.`);
  }

  private hitArea(p: Vec2): string | null {
    const ratio = this.app.cat.ratio;
    for (const a of [...this.app.project.areas].reverse()) {
      if (a.pts.length < 2) continue;
      if (pointInPoly(p, areaOutline(a, ratio))) return a.id;
    }
    return null;
  }

  /** The selected area, if any. */
  private selectedArea() {
    const sel = this.app.selection;
    return sel?.kind === 'area' ? this.app.project.areas.find((x) => x.id === sel.id) ?? null : null;
  }

  /** Bézier handle ends of the selected curved area, in world coordinates (skips zero-length ones). */
  handleEnds(a: { pts: Vec2[]; handles?: Handle[]; shape: string; curve?: boolean }): { vi: number; which: 0 | 1; at: Vec2 }[] {
    if (!a.curve) return [];
    const closed = a.shape === 'polygon', out: { vi: number; which: 0 | 1; at: Vec2 }[] = [];
    a.pts.forEach((pt, vi) => {
      const h = handleAt(a.pts, a.handles, vi, closed);
      ([0, 1] as const).forEach((which) => {
        if (!closed && ((vi === 0 && which === 0) || (vi === a.pts.length - 1 && which === 1))) return;
        if (Math.hypot(h[which][0], h[which][1]) < 1e-6) return;
        out.push({ vi, which, at: [pt[0] + h[which][0], pt[1] + h[which][1]] });
      });
    });
    return out;
  }

  private hitHandle(s: Vec2): { area: string; vi: number; which: 0 | 1 } | null {
    const a = this.selectedArea(); if (!a) return null;
    const r = 7 * (window.devicePixelRatio || 1);
    for (const h of this.handleEnds(a)) { const q = this.toScreen(h.at); if (Math.hypot(q[0] - s[0], q[1] - s[1]) < r) return { area: a.id, vi: h.vi, which: h.which }; }
    return null;
  }

  /** Corner handle of the selected area under the cursor (screen space). */
  private hitVertex(s: Vec2): { area: string; vi: number } | null {
    const sel = this.app.selection;
    if (sel?.kind !== 'area') return null;
    const a = this.app.project.areas.find((x) => x.id === sel.id); if (!a || a.prim?.type === 'ellipse' || (a.prim && a.pts.length > 4)) return null;
    const r = 8 * (window.devicePixelRatio || 1);
    for (let i = a.pts.length - 1; i >= 0; i--) { const q = this.toScreen(a.pts[i]); if (Math.hypot(q[0] - s[0], q[1] - s[1]) < r) return { area: a.id, vi: i }; }
    return null;
  }

  /**
   * Double-click: finishes the shape being drawn; on a curved area's point, switches it between a
   * smooth point and a sharp corner; on an edge of the selected area, adds a point there.
   */
  private onDouble(e: MouseEvent) {
    if (this.tool === 'area' && this.draft) { this.commitArea(this.draft, this.draftHandles); return; }
    const a = this.selectedArea();
    if (this.tool !== 'select' || !a) return;
    const s = this.evPt(e as PointerEvent), p = this.toWorld(s);
    const vh = this.hitVertex(s);
    if (vh && a.curve) {
      const cur = a.handles?.[vh.vi];
      const corner = !!cur && Math.hypot(...cur[0]) < 1e-6 && Math.hypot(...cur[1]) < 1e-6;
      this.app.edit(['areas'], (q) => { const x = q.areas.find((y) => y.id === a.id); if (!x) return; x.handles = x.pts.map((_, k) => x.handles?.[k] ?? null); x.handles[vh.vi] = corner ? null : [[0, 0], [0, 0]]; });
      this.app.setStatus(corner ? 'Point made smooth.' : 'Point made a sharp corner. Double-click it again to smooth it.');
      return;
    }
    const closed = a.shape === 'polygon';
    let best = -1, bd = 8 / this.scale * (window.devicePixelRatio || 1);
    if (a.curve) {
      bezierSegments(a.pts, a.handles, closed, 2).forEach((seg, i) => {
        const pts = [...seg, a.pts[(i + 1) % a.pts.length]];
        for (let k = 0; k + 1 < pts.length; k++) { const d = distToSegment(p, pts[k], pts[k + 1]); if (d < bd) { bd = d; best = i; } }
      });
    } else for (let i = 0; i + (closed ? 0 : 1) < a.pts.length; i++) {
      const d = distToSegment(p, a.pts[i], a.pts[(i + 1) % a.pts.length]);
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return;
    this.app.edit(['areas'], (q) => {
      const x = q.areas.find((y) => y.id === a.id); if (!x) return;
      x.pts.splice(best + 1, 0, p);
      if (x.handles) x.handles.splice(best + 1, 0, null);
      x.prim = undefined;
    });
    this.app.setStatus(a.curve ? 'Point added. Drag it or its handles to shape the curve.' : 'Corner added. Drag it to shape the area.');
  }

  /** Area problems, recomputed only when the areas, track or board change. */
  areaIssues(): AreaIssue[] {
    const app = this.app, key = `${app.areasVersion}:${app.layoutVersion}`;
    if (!this.issues || this.issues.key !== key) {
      this.issues = { key, list: areaIssues(app.project.areas, worldPieces(app.cat, app.project.layout), app.board.rings, app.cat.constants.roadbedWidth, app.cat.ratio) };
    }
    return this.issues.list;
  }

  private onKey(e: KeyboardEvent) {
    const app = this.app;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) app.redo(); else app.undo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); app.redo(); return; }
    if (this.tool === 'area' && this.draft) {
      if (e.key === 'Escape') { this.draft = null; this.draftHandles = []; this.draw(); return; }
      if (e.key === 'Enter') { this.commitArea(this.draft, this.draftHandles); return; }
      if (e.key === 'Backspace') { this.draft.pop(); this.draftHandles.pop(); if (!this.draft.length) this.draft = null; this.draw(); return; }
    }
    if (e.key === 'Escape') { this.setTool('select'); app.select(null); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { this.deleteSelection(); return; }
    if (e.key.toLowerCase() === 'r') { this.rotate(e.shiftKey ? -1 : 1); return; }
    if (e.key.toLowerCase() === 'f') { this.flip(); return; }
  }

  deleteSelection() {
    const s = this.app.selection;
    if (s?.kind === 'piece') this.app.edit(['layout'], (p) => { p.layout.pieces = p.layout.pieces.filter((x) => x.id !== s.id); });
    if (s?.kind === 'tunnel') this.app.edit(['settings'], (p) => { p.tunnels = p.tunnels.filter((x) => x.id !== s.id); });
    if (s?.kind === 'bridge') this.app.edit(['settings'], (p) => { p.bridges = p.bridges.filter((x) => x.id !== s.id); });
    if (s?.kind === 'model') this.app.edit(['models'], (p) => { p.models.placed = p.models.placed.filter((x) => x.id !== s.id); pruneLibrary(p); });
    if (s?.kind === 'area') this.app.edit(['areas', 'settings'], (p) => { p.areas = p.areas.filter((x) => x.id !== s.id); p.bridges = (p.bridges ?? []).filter((b) => b.road !== s.id); }); // (with the bridges on it)
    this.app.select(null);
  }

  /** Ghost: cycle the joining end (snapped) or turn 15° (free). Selected piece: re-attach by its next end, or turn 15°. */
  rotate(dir = 1) {
    const app = this.app, cat = app.cat;
    if (this.tool === 'place' && this.armed) {
      const g = this.ghost();
      if (g?.snapped) this.ghostEnd = (this.ghostEnd + 1) % pieceGeom(cat.pieces[this.armed], this.ghostMirror).ends.length;
      else this.ghostRot = normAngle(this.ghostRot + 15 * dir);
      this.draw(); return;
    }
    const sel = app.selection;
    if (sel?.kind === 'bridge') { app.edit(['settings'], (p) => { const b = p.bridges.find((x) => x.id === sel.id); if (b) b.rot = normAngle(b.rot + 15 * dir); }); return; }
    if (sel?.kind === 'tunnel') { app.edit(['settings'], (p) => { const t = p.tunnels.find((x) => x.id === sel.id); if (t) t.rot = normAngle(t.rot + 15 * dir); }); return; }
    const s = sel; if (s?.kind !== 'piece') return;
    const wps = worldPieces(cat, app.project.layout);
    const me = wps.find((w) => w.placed.id === s.id)!;
    const others = wps.filter((w) => w.placed.id !== s.id);
    const { open } = connectivity(others);
    // find an open end of the others that one of my ends sits on
    const join = open.find((o) => me.ends.some((e) => dist([e.x, e.y], [o.pose.x, o.pose.y]) < 1.5));
    app.edit(['layout'], (p) => {
      const pc = p.layout.pieces.find((x) => x.id === s.id)!;
      if (join) {
        const n = me.ends.length;
        const cur = me.ends.findIndex((e) => dist([e.x, e.y], [join.pose.x, join.pose.y]) < 1.5);
        const np = placeAt(cat, pc.piece, join.pose, (cur + 1) % n, pc.mirror);
        pc.x = np.x; pc.y = np.y; pc.rot = np.rot;
      } else {
        const e0 = me.ends[0];
        const r = 15 * dir;
        const c = Math.cos((r * Math.PI) / 180), sn = Math.sin((r * Math.PI) / 180);
        const dx = pc.x - e0.x, dy = pc.y - e0.y;
        pc.x = e0.x + dx * c - dy * sn; pc.y = e0.y + dx * sn + dy * c; pc.rot = normAngle(pc.rot + r);
      }
    });
  }

  /** Curves mirror; turnouts swap to the opposite hand. */
  flip() {
    const app = this.app, cat = app.cat;
    const swap = (piece: string): { piece: string; mirror: boolean | null } => {
      const d = cat.pieces[piece];
      if (d.kind === 'turnout') {
        const other = Object.entries(cat.pieces).find(([, q]) => q.kind === 'turnout' && (q as TurnoutDef).hand !== d.hand && (q as TurnoutDef).divRadius === d.divRadius && (q as TurnoutDef).length === d.length);
        return { piece: other ? other[0] : piece, mirror: null };
      }
      return { piece, mirror: d.kind === 'curve' ? true : null };
    };
    if (this.tool === 'place' && this.armed) {
      const r = swap(this.armed);
      if (r.mirror) this.ghostMirror = !this.ghostMirror; else this.armed = r.piece;
      this.draw(); return;
    }
    const s = app.selection; if (s?.kind !== 'piece') return;
    app.edit(['layout'], (p) => {
      const pc = p.layout.pieces.find((x) => x.id === s.id)!;
      const wp = worldPieces(cat, { pieces: [pc] })[0];
      const r = swap(pc.piece);
      const anchor = wp.ends[0];
      if (r.mirror) pc.mirror = !pc.mirror; else pc.piece = r.piece;
      const np = placeAt(cat, pc.piece, { x: anchor.x, y: anchor.y, h: normAngle(anchor.h + 180) }, 0, pc.mirror);
      pc.x = np.x; pc.y = np.y; pc.rot = np.rot;
    });
  }

  private updateReadout() {
    const p = this.mouse;
    const g = this.app.preview?.fittedGrid ?? this.app.terrain;
    const z = sample(g, p[0], p[1]);
    let s = `x ${p[0].toFixed(1)}  y ${p[1].toFixed(1)}  ground ${z.toFixed(1)} mm`;
    if (this.measure) {
      const d = dist(this.measure.a, this.measure.b);
      const ratio = this.app.cat.ratio;
      s += `\nDistance ${d.toFixed(1)} mm  (Δx ${(this.measure.b[0] - this.measure.a[0]).toFixed(1)}, Δy ${(this.measure.b[1] - this.measure.a[1]).toFixed(1)})  ≈ ${(d * ratio / 1000).toFixed(1)} scale m / ${(d * ratio / 304.8).toFixed(0)} scale ft`;
    }
    this.onReadout(s);
  }

  /** Hypsometric tint: green lowland to brown to pale peaks (desert: pale sand to orange to red rock). */
  private tint(img: ImageData, k: number, v: number) {
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    if (this.app.project.terrain.palette === 'desert') {
      const [r, g, b] = desertColour(v, 0);
      img.data[k] = r; img.data[k + 1] = g; img.data[k + 2] = b; img.data[k + 3] = 255;
      return;
    }
    img.data[k] = v < 0.5 ? 120 + v * 140 : 190 + (v - 0.5) * 120;
    img.data[k + 1] = v < 0.5 ? 160 - v * 40 : 140 + (v - 0.5) * 160;
    img.data[k + 2] = v < 0.5 ? 100 - v * 60 : 70 + (v - 0.5) * 300;
    img.data[k + 3] = 255;
  }

  /**
   * Terrain image, rebuilt only when the terrain version changes. During a brush stroke only the
   * touched cells are repainted (with the colour range frozen at the start of the stroke).
   */
  private terrainImage(): HTMLCanvasElement | null {
    const app = this.app;
    const g = app.preview?.fittedGrid ?? app.terrain;
    const im = this.img;
    if (im && im.version === app.terrainVersion && im.grid === g) return im.canvas;
    if (im && im.grid === g && app.dirtyRect && im.nx === g.nx && im.ny === g.ny) {
      time('terrain image (partial)', () => {
        const r = app.dirtyRect!;
        const st = im.step, w = im.data.width, h = im.data.height;
        const pi0 = Math.floor(r.i0 / st), pi1 = Math.min(w - 1, Math.ceil(r.i1 / st));
        const pj0 = Math.floor(r.j0 / st), pj1 = Math.min(h - 1, Math.ceil(r.j1 / st));
        for (let j = pj0; j <= pj1; j++) for (let i = pi0; i <= pi1; i++) {
          this.tint(im.data, ((h - 1 - j) * w + i) * 4, (g.h[Math.min(g.ny - 1, j * st) * g.nx + Math.min(g.nx - 1, i * st)] - im.min) / im.span);
        }
        im.canvas.getContext('2d')!.putImageData(im.data, 0, 0, pi0, h - 1 - pj1, pi1 - pi0 + 1, pj1 - pj0 + 1);
      });
      im.version = app.terrainVersion;
      return im.canvas;
    }
    return time('terrain image (full)', () => {
      const step = Math.max(1, Math.ceil(Math.max(g.nx, g.ny) / 700));
      const w = Math.ceil(g.nx / step), h = Math.ceil(g.ny / step);
      const canvas = im && im.canvas.width === w && im.canvas.height === h ? im.canvas : document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      const data = ctx.createImageData(w, h);
      const { min, max } = gridRange(g);
      const span = max - min || 1;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        this.tint(data, ((h - 1 - j) * w + i) * 4, (g.h[Math.min(g.ny - 1, j * step) * g.nx + Math.min(g.nx - 1, i * step)] - min) / span);
      }
      ctx.putImageData(data, 0, 0);
      this.img = { canvas, data, grid: g, version: app.terrainVersion, step, min, span, nx: g.nx, ny: g.ny };
      return canvas;
    });
  }

  /** Layout checks only change with the track, board or settings. */
  checks() {
    const app = this.app;
    if (!this.chk || this.chk.version !== app.layoutVersion) {
      this.chk = { version: app.layoutVersion, result: time('checkLayout', () => checkLayout(app.cat, app.project.layout, app.project.inventory, app.board.rings, app.project.board.trackMargin)) };
    }
    return this.chk.result;
  }

  draw() { time('2D draw', () => this.drawNow()); }

  private drawNow() {
    const { ctx, canvas, app } = this;
    if (!canvas.width) return;
    if (!this.fitted) this.fit();
    const css = getComputedStyle(document.documentElement);
    const v = (n: string, f: string) => css.getPropertyValue(n).trim() || f;
    const ink = v('--ink', '#222'), accent = v('--accent', '#2463eb');
    const laneW = (lanes: 1 | 2) => newArea('', 'road', [], app.cat.ratio, 0, lanes).width!;
    const seam = v('--seam', '#3653a8'), trackC = v('--track', '#555b66'), trackBad = v('--track-bad', '#c0392b');
    const tunnelC = v('--tunnel', '#8b5a2b'), tunnelInk = v('--tunnel-ink', '#5c3b1c'), measureC = v('--measure', '#0a9396');
    const addC = v('--model-add', '#2a9d8f'), subC = v('--model-sub', '#e76f51'), openEnd = v('--open-end', '#e67e22');
    const alpha = (c: string, a: number) => {
      const m = /^#([0-9a-f]{6})$/i.exec(c);
      if (!m) return c;
      const n = parseInt(m[1], 16);
      return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
    };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const dpr = window.devicePixelRatio || 1;
    const board = app.board;
    const path = (ring: Vec2[]) => { ctx.beginPath(); ring.forEach((p, i) => { const s = this.toScreen(p); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); }); ctx.closePath(); };
    // terrain clipped to the board
    ctx.save();
    ctx.beginPath();
    for (const r of board.rings) { r.forEach((p, i) => { const s = this.toScreen(p); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); }); ctx.closePath(); }
    ctx.clip('evenodd');
    const img = this.terrainImage();
    const g = app.preview?.fittedGrid ?? app.terrain;
    if (img) {
      const a = this.toScreen([g.x0, g.y0 + (g.ny - 1) * g.cell]);
      const b = this.toScreen([g.x0 + (g.nx - 1) * g.cell, g.y0]);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, a[0], a[1], b[0] - a[0], b[1] - a[1]);
    }
    ctx.restore();
    ctx.strokeStyle = ink; ctx.lineWidth = 2 * dpr;
    for (const r of board.rings) { path(r); ctx.stroke(); }
    for (const h of board.holes) { const s = this.toScreen([h.x, h.y]); ctx.beginPath(); ctx.arc(s[0], s[1], Math.max(2, h.diameter / 2 * this.scale), 0, Math.PI * 2); ctx.stroke(); }
    // seams
    const tiling = (app.build ?? app.preview)?.tiling ?? app.lastTiling;
    if (tiling) {
      ctx.strokeStyle = seam; ctx.lineWidth = 1.5 * dpr; ctx.setLineDash([8 * dpr, 6 * dpr]);
      for (const t of tiling.tiles) for (const r of t.rings) { path(r); ctx.stroke(); }
      ctx.setLineDash([]);
      if (app.testPair) {
        ctx.fillStyle = alpha(accent, 0.18);
        for (const t of tiling.tiles) if (app.testPair.includes(t.id)) for (const r of t.rings) { path(r); ctx.fill(); }
      }
      ctx.fillStyle = seam; ctx.font = `bold ${12 * dpr}px sans-serif`; ctx.textAlign = 'center';
      ctx.strokeStyle = v('--panel', '#fff'); ctx.lineWidth = 3 * dpr; ctx.lineJoin = 'round';
      for (const t of tiling.tiles) { const s = this.toScreen([(t.bounds.minX + t.bounds.maxX) / 2, (t.bounds.minY + t.bounds.maxY) / 2]); ctx.strokeText(t.id, s[0], s[1]); ctx.fillText(t.id, s[0], s[1]); }
    }
    // scenery areas (under the track)
    const cat = app.cat;
    const areaC = (k: AreaKind) => v(AREA_KINDS[k].token, AREA_KINDS[k].color);
    const issues = this.areaIssues();
    const badAreas = new Set(issues.filter((x) => x.level === 'bad').map((x) => x.area));
    const line = (pts: Vec2[]) => { ctx.beginPath(); pts.forEach((p, i) => { const q = this.toScreen(p); if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); }); };
    const sidewalkC = v('--area-sidewalk', '#c8c2b6'), marking = 'rgba(255,255,255,0.85)';
    const roadsDrawn = app.project.areas.filter((a) => isRoad(a) && !isTrail(a) && a.pts.length >= 2);
    const riversDrawn = app.project.areas.filter((a) => isRiver(a) && a.pts.length >= 2);
    const junctions = roadJunctions(roadsDrawn, cat.ratio);
    // straight-sided and curved plots
    for (const ar of app.project.areas) {
      if (ar.shape !== 'polygon' || ar.pts.length < 2) continue;
      const sel = app.selection?.kind === 'area' && app.selection.id === ar.id, col = areaC(ar.kind);
      ctx.lineJoin = 'round';
      path(areaPath(ar));
      ctx.fillStyle = alpha(col, ar.kind === 'building' ? 0.6 : ar.kind === 'water' ? 0.55 : 0.4); ctx.fill();
      if (ar.kind === 'foliage' || ar.kind === 'field') { ctx.setLineDash([4 * dpr, 3 * dpr]); }
      ctx.strokeStyle = sel ? accent : badAreas.has(ar.id) ? trackBad : col; ctx.lineWidth = (sel ? 2.5 : 1.5) * dpr; ctx.stroke(); ctx.setLineDash([]);
    }
    // plateaus, mesas and buttes: cliff marks (hachures) round the rim, pointing downhill, longer for taller cliffs
    for (const ar of app.project.areas) {
      if (!isLandform(ar) || ar.pts.length < 3) continue;
      const ring = areaPath(ar), sgn = signedArea(ring) > 0 ? 1 : -1, col = areaC(ar.kind);
      const lf = landformOf(ar, cat.ratio), len = Math.max(3 * dpr, Math.min(14 * dpr, lf.height * lf.cliff * 0.35 * this.scale));
      ctx.strokeStyle = alpha(col, 0.95); ctx.lineWidth = Math.max(1, 1.2 * dpr); ctx.lineCap = 'butt';
      let carry = 0;
      const gap = Math.max(4 * dpr, 6 * dpr) / this.scale;
      for (let i = 0; i < ring.length; i++) {
        const a0 = ring[i], b0 = ring[(i + 1) % ring.length], L = dist(a0, b0);
        if (L < 1e-9) continue;
        if (carry >= L) { carry -= L; continue; }
        const nx = ((b0[1] - a0[1]) / L) * sgn, ny = (-(b0[0] - a0[0]) / L) * sgn; // outward
        for (let t = carry; t < L; t += gap) {
          const x = a0[0] + ((b0[0] - a0[0]) * t) / L, y = a0[1] + ((b0[1] - a0[1]) * t) / L, sc = this.toScreen([x, y]);
          ctx.beginPath(); ctx.moveTo(sc[0], sc[1]); ctx.lineTo(sc[0] + nx * len, sc[1] - ny * len); ctx.stroke();
          carry = t + gap - L;
        }
      }
    }
    // rivers: a water ribbon with darker banks and a few arrows showing which way it flows
    for (const ar of riversDrawn) {
      const sel = app.selection?.kind === 'area' && app.selection.id === ar.id, col = areaC(ar.kind);
      const rl = roadLine(ar, cat.ratio), w = corridor(ar, cat.ratio).road;
      ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
      line(rl); ctx.strokeStyle = alpha(col, 0.9); ctx.lineWidth = Math.max(3, w * this.scale); ctx.stroke();
      line(rl); ctx.strokeStyle = alpha('#ffffff', 0.25); ctx.lineWidth = Math.max(1, w * 0.35 * this.scale); ctx.stroke();
      ctx.lineCap = 'butt';
      // flow arrows every ~150 mm, pointing downstream
      const rp = riverOf(app.terrain, app.project.areas, ar, cat.ratio, app.waterCaps), flow = rp.downstream;
      const total = rl.slice(1).reduce((t, q, i) => t + dist(q, rl[i]), 0);
      ctx.fillStyle = alpha('#ffffff', 0.8);
      for (let at = 75; at < total - 20; at += 150) {
        let acc = 0, k = 1;
        while (k < rl.length - 1 && acc + dist(rl[k], rl[k - 1]) < at) { acc += dist(rl[k], rl[k - 1]); k++; }
        const a0 = rl[k - 1], b0 = rl[k], t = (at - acc) / (dist(a0, b0) || 1);
        const c = this.toScreen([a0[0] + (b0[0] - a0[0]) * t, a0[1] + (b0[1] - a0[1]) * t]);
        const ang = Math.atan2(-(b0[1] - a0[1]) * flow, (b0[0] - a0[0]) * flow), r = Math.max(4 * dpr, Math.min(w * 0.3 * this.scale, 10 * dpr));
        ctx.beginPath(); ctx.moveTo(c[0] + Math.cos(ang) * r, c[1] + Math.sin(ang) * r);
        ctx.lineTo(c[0] + Math.cos(ang + 2.5) * r, c[1] + Math.sin(ang + 2.5) * r); ctx.lineTo(c[0] + Math.cos(ang - 2.5) * r, c[1] + Math.sin(ang - 2.5) * r); ctx.closePath(); ctx.fill();
      }
      // waterfalls: a white lip across the river with a short dark shadow below it
      for (const f of rp.falls) {
        const nx = -Math.sin(f.heading) * (w / 2 + 2), ny = Math.cos(f.heading) * (w / 2 + 2);
        // (the heading already points downstream)
        const dx = Math.cos(f.heading), dy = Math.sin(f.heading), fs = fallShape(f, w / 2, cat.ratio);
        // the lip as it's cut: a ragged horseshoe set back into the river, with the face's shadow below it
        const lip: Vec2[] = [], foot: Vec2[] = [];
        for (let i = 0; i <= 16; i++) {
          const uu = -1 + i / 8, bk = fs.back(uu), ox = -Math.sin(f.heading) * (w / 2) * uu, oy = Math.cos(f.heading) * (w / 2) * uu;
          lip.push([f.at[0] + ox - dx * bk, f.at[1] + oy - dy * bk]);
          foot.push([f.at[0] + ox + dx * (fs.run - bk), f.at[1] + oy + dy * (fs.run - bk)]);
        }
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        line(foot); ctx.strokeStyle = alpha('#0b2540', 0.5); ctx.lineWidth = Math.max(2 * dpr, 4 * this.scale); ctx.stroke();
        line(lip); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(2 * dpr, 3 * this.scale); ctx.stroke();
        ctx.lineCap = 'butt';
        const lp = this.toScreen([f.at[0] + nx * 1.6, f.at[1] + ny * 1.6]);
        ctx.font = `600 ${10 * dpr}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.strokeStyle = v('--panel', '#fff'); ctx.lineWidth = 3 * dpr; const lbl = `Falls ${(f.top - f.bottom).toFixed(0)} mm`;
        ctx.strokeText(lbl, lp[0], lp[1]); ctx.fillStyle = ink; ctx.fillText(lbl, lp[0], lp[1]); ctx.textBaseline = 'alphabetic';
      }
      if (sel || badAreas.has(ar.id)) { path(areaOutline(ar, cat.ratio)); ctx.strokeStyle = sel ? accent : trackBad; ctx.lineWidth = 2 * dpr; ctx.stroke(); }
    }
    // hiking paths: an earthy ribbon of wandering width, with a dotted line along the middle
    for (const ar of app.project.areas) {
      if (!isTrail(ar) || ar.pts.length < 2) continue;
      const sel = app.selection?.kind === 'area' && app.selection.id === ar.id, col = areaC(ar.kind);
      const e = trailEdges(ar, cat.ratio, Math.max(1, 3 / Math.max(this.scale, 1e-6)));
      path([...e.left, ...[...e.right].reverse()]);
      ctx.fillStyle = alpha(col, 0.85); ctx.fill();
      ctx.strokeStyle = sel ? accent : badAreas.has(ar.id) ? trackBad : alpha(col, 1); ctx.lineWidth = (sel ? 2.5 : 1) * dpr; ctx.stroke();
      ctx.setLineDash([1.5 * dpr, 4 * dpr]); line(e.centre); ctx.strokeStyle = alpha('#ffffff', 0.55); ctx.lineWidth = Math.max(1, 1.2 * dpr); ctx.stroke(); ctx.setLineDash([]);
    }
    // roads in layers, so where they meet the surfaces merge: every sidewalk, then every carriageway
    // (covering sidewalks that run across another road), then markings, which stop at junctions
    ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
    for (const ar of roadsDrawn) {
      const c = corridor(ar, cat.ratio), rl = roadLine(ar, cat.ratio), sideways = ar.sidewalks ?? 'none';
      if (!c.sidewalk) continue;
      ctx.strokeStyle = sidewalkC; ctx.lineWidth = Math.max(1, c.sidewalk * this.scale);
      if (sideways === 'left' || sideways === 'both') { line(offsetPolyline(rl, c.road / 2 + c.sidewalk / 2)); ctx.stroke(); }
      if (sideways === 'right' || sideways === 'both') { line(offsetPolyline(rl, -(c.road / 2 + c.sidewalk / 2))); ctx.stroke(); }
    }
    for (const ar of roadsDrawn) {
      const c = corridor(ar, cat.ratio);
      line(roadLine(ar, cat.ratio)); ctx.strokeStyle = areaC(ar.kind); ctx.lineWidth = Math.max(2, c.road * this.scale); ctx.stroke();
    }
    for (const j of junctions) {
      // fill the wedge where two road ends meet at an angle, and pave the middle of a junction
      const w = Math.min(...j.roads.map((id) => { const r = roadsDrawn.find((x) => x.id === id); return r ? corridor(r, cat.ratio).road / 2 : 0; }));
      const sc = this.toScreen(j.at); ctx.fillStyle = areaC('road'); ctx.beginPath(); ctx.arc(sc[0], sc[1], Math.max(1, w * this.scale), 0, Math.PI * 2); ctx.fill();
    }
    ctx.save();
    const clipJ = junctions.filter((j) => j.kind !== 'join');
    if (clipJ.length) {
      ctx.beginPath(); ctx.rect(0, 0, canvas.width, canvas.height);
      for (const j of clipJ) { const sc = this.toScreen(j.at); ctx.moveTo(sc[0] + j.radius * this.scale, sc[1]); ctx.arc(sc[0], sc[1], j.radius * this.scale, 0, Math.PI * 2, true); }
      ctx.clip('evenodd');
    }
    for (const ar of roadsDrawn) {
      const c = corridor(ar, cat.ratio), rl = roadLine(ar, cat.ratio);
      ctx.strokeStyle = marking; ctx.lineWidth = Math.max(1, 0.6 * this.scale);
      if ((ar.lanes ?? 2) === 2) { ctx.setLineDash([3 * this.scale, 3 * this.scale]); line(rl); ctx.stroke(); ctx.setLineDash([]); }
      else for (const o of [c.road / 2 - 1.5, -(c.road / 2 - 1.5)]) { line(offsetPolyline(rl, o)); ctx.stroke(); }
    }
    ctx.restore();
    for (const ar of roadsDrawn) {
      const sel = app.selection?.kind === 'area' && app.selection.id === ar.id;
      if (sel || badAreas.has(ar.id)) { path(areaOutline(ar, cat.ratio)); ctx.strokeStyle = sel ? accent : trackBad; ctx.lineWidth = 2 * dpr; ctx.stroke(); }
    }
    // handles, points and labels on top
    for (const ar of app.project.areas) {
      if (ar.pts.length < 2) continue;
      const sel = app.selection?.kind === 'area' && app.selection.id === ar.id;
      if (sel && hasRoute(ar)) {
        // a road with switchbacks: the line drawn (what its points shape), dashed under its wound route
        ctx.setLineDash([5 * dpr, 4 * dpr]); line(drawnLine(ar, cat.ratio)); ctx.strokeStyle = alpha(accent, 0.8); ctx.lineWidth = 1.5 * dpr; ctx.stroke(); ctx.setLineDash([]);
      }
      if (sel) {
        // Bézier handles: a line from the point to each handle end, with a round knob
        ctx.strokeStyle = alpha(accent, 0.8); ctx.lineWidth = 1 * dpr;
        for (const h of this.handleEnds(ar)) {
          const a0 = this.toScreen(ar.pts[h.vi]), b0 = this.toScreen(h.at);
          ctx.beginPath(); ctx.moveTo(a0[0], a0[1]); ctx.lineTo(b0[0], b0[1]); ctx.stroke();
          ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(b0[0], b0[1], 3.5 * dpr, 0, Math.PI * 2); ctx.fill();
        }
      }
      if (sel && !(ar.prim?.type === 'ellipse' || (ar.prim && ar.pts.length > 4))) for (const q of ar.pts) { const sc = this.toScreen(q); ctx.fillStyle = v('--panel', '#fff'); ctx.strokeStyle = accent; ctx.lineWidth = 1.5 * dpr; ctx.fillRect(sc[0] - 4 * dpr, sc[1] - 4 * dpr, 8 * dpr, 8 * dpr); ctx.strokeRect(sc[0] - 4 * dpr, sc[1] - 4 * dpr, 8 * dpr, 8 * dpr); }
      const lp = this.toScreen(labelPoint(ar));
      ctx.font = `600 ${11 * dpr}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.strokeStyle = v('--panel', '#fff'); ctx.lineWidth = 3 * dpr; ctx.strokeText(ar.name, lp[0], lp[1]);
      ctx.fillStyle = ink; ctx.fillText(ar.name, lp[0], lp[1]); ctx.textBaseline = 'alphabetic';
    }
    // track
    const wps = worldPieces(cat, app.project.layout);
    const chk = this.checks();
    const bad = new Set([...chk.overlaps.flatMap((o) => [o.a, o.b]), ...chk.outside.map((o) => o.piece)]);
    const tunnelPieces = new Set<number>();
    if (app.preview) for (const s of app.preview.fit.samples) if (s.kind === 'tunnel') tunnelPieces.add(s.piece);
    const bridgeC = v('--bridge', '#7d8597'), bridgeInk = v('--bridge-ink', '#3d4350');
    const drawPiece = (wp: WorldPiece, color: string, alpha = 1) => {
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'butt';
      for (const s of wp.paths) {
        const pts = sampleSeg(s, 4);
        ctx.beginPath(); pts.forEach((q, i) => { const sc = this.toScreen([q.x, q.y]); if (i) ctx.lineTo(sc[0], sc[1]); else ctx.moveTo(sc[0], sc[1]); });
        ctx.strokeStyle = color; ctx.lineWidth = Math.max(2, cat.constants.roadbedWidth * this.scale); ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = Math.max(1, 1 * dpr); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };
    wps.forEach((wp, i) => {
      const sel = app.selection?.kind === 'piece' && app.selection.id === wp.placed.id;
      const color = sel ? accent : bad.has(i) ? trackBad : tunnelPieces.has(i) ? tunnelC : trackC;
      drawPiece(wp, color);
      for (const w of wp.wirePoints) { const s = this.toScreen(w.p); ctx.fillStyle = w.kind === 'feeder' ? '#e9c46a' : '#f4a261'; ctx.beginPath(); ctx.arc(s[0], s[1], 4 * dpr, 0, Math.PI * 2); ctx.fill(); }
      if (wp.placed.section && wp.placed.section !== 'auto') { const e = wp.ends[0]; const s = this.toScreen([e.x, e.y]); ctx.fillStyle = ink; ctx.font = `${10 * dpr}px sans-serif`; ctx.fillText(wp.placed.section === 'tunnel' ? 'T' : wp.placed.section === 'bridge' ? 'B' : 'C', s[0] + 8, s[1] - 8); }
    });
    // tunnel overlay from preview
    if (app.preview) {
      ctx.strokeStyle = tunnelC; ctx.lineWidth = Math.max(2, (cat.constants.clearance.width + 4) * this.scale); ctx.globalAlpha = 0.35;
      for (const line of app.preview.fit.tunnelLines) { ctx.beginPath(); line.forEach((p, i) => { const s = this.toScreen(p); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); }); ctx.stroke(); }
      ctx.globalAlpha = 1;
      // bridge decks: the deck outline (with its bearings), parapets drawn as edges, and the piers
      const lvB = levelsFor(cat, app.project.fit);
      for (const br of app.preview.fit.bridges ?? []) {
        for (const dl of br.deck) {
          ctx.lineCap = 'butt'; ctx.lineJoin = 'round';
          line(dl); ctx.strokeStyle = bridgeInk; ctx.lineWidth = Math.max(3, 2 * lvB.deckHalfWidth * this.scale); ctx.stroke();
          line(dl); ctx.strokeStyle = bridgeC; ctx.lineWidth = Math.max(2, (2 * lvB.deckHalfWidth - 3) * this.scale); ctx.stroke();
        }
      }
      for (const run of app.preview.fit.runs) for (const pt of run.portals) { const s = this.toScreen([pt.x, pt.y]); ctx.fillStyle = tunnelC; ctx.fillRect(s[0] - 5, s[1] - 5, 10, 10); }
      const tight = this.tightPoints();
      if (tight.length) {
        ctx.fillStyle = alpha(trackBad, 0.35);
        const r = Math.max(3 * dpr, levelsFor(cat, app.project.fit).boreHalfWidth * this.scale);
        for (const p of tight) { const s = this.toScreen(p); ctx.beginPath(); ctx.arc(s[0], s[1], r, 0, Math.PI * 2); ctx.fill(); }
      }
    }
    // open ends
    for (const o of chk.openEnds) {
      const s = this.toScreen([o.pose.x, o.pose.y]);
      const a = (-o.pose.h * Math.PI) / 180;
      ctx.fillStyle = openEnd;
      ctx.beginPath(); ctx.moveTo(s[0] + Math.cos(a) * 10 * dpr, s[1] + Math.sin(a) * 10 * dpr);
      ctx.lineTo(s[0] + Math.cos(a + 2.4) * 7 * dpr, s[1] + Math.sin(a + 2.4) * 7 * dpr);
      ctx.lineTo(s[0] + Math.cos(a - 2.4) * 7 * dpr, s[1] + Math.sin(a - 2.4) * 7 * dpr); ctx.closePath(); ctx.fill();
    }
    // models
    for (const m of app.project.models.placed) {
      const fp = modelFootprint(app, m); if (!fp) continue;
      path(fp);
      const sel = app.selection?.kind === 'model' && app.selection.id === m.id;
      // coloured by its scenery kind; a subtractive model keeps its cut-out colour
      const kc = m.mode === 'sub' ? subC : areaC(m.kind ?? 'other');
      ctx.fillStyle = alpha(kc, 0.45);
      ctx.fill();
      ctx.strokeStyle = sel ? accent : kc; ctx.lineWidth = (sel ? 2.5 : 1.5) * dpr;
      if (m.separate) ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.stroke(); ctx.setLineDash([]);
    }
    // track on bridges goes over the deck
    if (app.preview?.fit.bridges?.length) {
      const onBridge = new Set<number>();
      for (const sm of app.preview.fit.samples) if (sm.kind === 'bridge') onBridge.add(sm.piece);
      wps.forEach((wp, i) => { if (onBridge.has(i)) drawPiece(wp, app.selection?.kind === 'piece' && app.selection.id === wp.placed.id ? accent : bad.has(i) ? trackBad : trackC); });
      // parapets either side and the deck ends, so the deck reads as a bridge at any zoom
      const hwB = levelsFor(cat, app.project.fit).deckHalfWidth, edge = Math.max(2 * dpr, 3 * this.scale);
      ctx.strokeStyle = bridgeInk; ctx.lineCap = 'butt'; ctx.lineWidth = edge;
      for (const br of app.preview.fit.bridges) for (const dl of br.deck) {
        const off = hwB + edge / this.scale / 2;
        line(offsetPolyline(dl, off)); ctx.stroke();
        line(offsetPolyline(dl, -off)); ctx.stroke();
        for (const [e, f] of [[dl[0], dl[1]], [dl[dl.length - 1], dl[dl.length - 2]]] as [Vec2, Vec2][]) {
          const L = dist(e, f) || 1, nx = -(f[1] - e[1]) / L * off, ny = (f[0] - e[0]) / L * off;
          line([[e[0] + nx, e[1] + ny], [e[0] - nx, e[1] - ny]]); ctx.stroke();
        }
      }
    }
    // road bridges: the parapets along both sides of the road over the span, and the deck's ends
    for (const rb of app.preview?.fit.roadBridges ?? []) {
      const edge = Math.max(2 * dpr, 2.5 * this.scale);
      ctx.strokeStyle = bridgeInk; ctx.lineWidth = edge; ctx.lineCap = 'butt';
      line(offsetPolyline(rb.line, rb.left + edge / this.scale / 2)); ctx.stroke();
      line(offsetPolyline(rb.line, -rb.right - edge / this.scale / 2)); ctx.stroke();
      for (const [e, f] of [[rb.line[0], rb.line[1]], [rb.line[rb.line.length - 1], rb.line[rb.line.length - 2]]] as [Vec2, Vec2][]) {
        const L = dist(e, f) || 1, nx = -(f[1] - e[1]) / L, ny = (f[0] - e[0]) / L;
        line([[e[0] + nx * rb.left, e[1] + ny * rb.left], [e[0] - nx * rb.right, e[1] - ny * rb.right]]); ctx.stroke();
      }
    }
    // each bridge's style: its supports, and a mark along the deck (truss zig-zag, heavy girder edges, arches)
    if (app.preview) {
      const fit = app.preview.fit, bs = bridgeSettings(cat, app.project.fit);
      const styled = [...trackBridges(fit.bridges ?? [], fit.levels, bs), ...roadBridgesStyled(fit.roadBridges ?? [], bs)];
      for (const sb of styled) this.drawBridgeStyle(sb, bs.pier, bridgeInk, line);
    }
    // the grade: a height label at each joint where the track changes grade
    if (app.rise.max > 0.05) this.drawGradeLabels(wps, ink, line);
    // bridge objects
    for (const b of app.project.bridges ?? []) {
      const sel = app.selection?.kind === 'bridge' && app.selection.id === b.id;
      path(bridgeCorners(b));
      ctx.fillStyle = alpha(bridgeC, 0.18); ctx.fill();
      ctx.setLineDash([6 * dpr, 4 * dpr]); ctx.lineWidth = (sel ? 2.5 : 1.5) * dpr; ctx.strokeStyle = sel ? accent : bridgeInk; ctx.stroke();
      ctx.setLineDash([]);
      const c = this.toScreen([b.x, b.y]);
      ctx.fillStyle = bridgeInk; ctx.font = `bold ${11 * dpr}px sans-serif`; ctx.textAlign = 'center';
      ctx.fillText('Bridge', c[0], c[1] - (b.width / 2) * this.scale - 4 * dpr);
    }
    // tunnel objects
    for (const t of app.project.tunnels) {
      const sel = app.selection?.kind === 'tunnel' && app.selection.id === t.id;
      const c = this.toScreen([t.x, t.y]);
      ctx.save();
      ctx.translate(c[0], c[1]); ctx.rotate((-t.rot * Math.PI) / 180);
      ctx.beginPath(); ctx.ellipse(0, 0, (t.length / 2) * this.scale, (t.width / 2) * this.scale, 0, 0, Math.PI * 2);
      ctx.fillStyle = alpha(tunnelC, 0.22); ctx.fill();
      ctx.setLineDash([6 * dpr, 4 * dpr]); ctx.lineWidth = (sel ? 2.5 : 1.5) * dpr; ctx.strokeStyle = sel ? accent : tunnelC; ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      ctx.fillStyle = tunnelInk; ctx.font = `bold ${11 * dpr}px sans-serif`; ctx.textAlign = 'center';
      ctx.fillText('Tunnel', c[0], c[1] - (t.width / 2) * this.scale - 4 * dpr);
    }
    // fixings & joints
    if (app.build) {
      for (const f of app.build.fixings) { const s = this.toScreen(f.p); ctx.strokeStyle = subC; ctx.lineWidth = 1.5 * dpr; ctx.beginPath(); ctx.arc(s[0], s[1], 4 * dpr, 0, Math.PI * 2); ctx.stroke(); }
      for (const j of app.build.joints) { const s = this.toScreen(j.p); ctx.fillStyle = j.style === 'magnets' ? trackBad : addC; ctx.beginPath(); ctx.arc(s[0], s[1], 3 * dpr, 0, Math.PI * 2); ctx.fill(); }
    }
    // ghost
    const gh = this.tool === 'place' ? this.ghost() : null;
    if (gh) drawPiece(worldPieces(cat, { pieces: [gh.pp] })[0], gh.snapped ? accent : v('--muted', '#888'), 0.6);
    // brush
    if (this.tool === 'brush') { const s = this.toScreen(this.mouse); ctx.strokeStyle = accent; ctx.lineWidth = 1.5 * dpr; ctx.beginPath(); ctx.arc(s[0], s[1], this.brush.radius * this.scale, 0, Math.PI * 2); ctx.stroke(); }
    // measurements
    const drawMeasure = (a: Vec2, b: Vec2, label: string) => {
      const sa = this.toScreen(a), sb = this.toScreen(b);
      ctx.strokeStyle = measureC; ctx.fillStyle = measureC; ctx.lineWidth = 2 * dpr;
      ctx.beginPath(); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]); ctx.stroke();
      for (const q of [sa, sb]) { ctx.beginPath(); ctx.arc(q[0], q[1], 3 * dpr, 0, Math.PI * 2); ctx.fill(); }
      ctx.font = `bold ${12 * dpr}px sans-serif`; ctx.textAlign = 'left';
      ctx.fillText(label, (sa[0] + sb[0]) / 2 + 6, (sa[1] + sb[1]) / 2 - 6);
    };
    for (const m of app.project.measurements) drawMeasure([m.a[0], m.a[1]], [m.b[0], m.b[1]], `${m.label ? m.label + ' ' : ''}${Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]).toFixed(1)} mm`);
    if (this.measure) drawMeasure(this.measure.a, this.measure.b, `${dist(this.measure.a, this.measure.b).toFixed(1)} mm`);
    // area being drawn
    if (this.tool === 'area') {
      const col = areaC(this.areaKind);
      // where a road point would land when it snaps to another road
      if ((this.areaKind === 'road' || this.areaKind === 'trail') && this.drag?.mode !== 'pen') {
        const sp = this.snapPoint(this.mouse, undefined, true);
        if (dist(sp, this.mouse) > 1e-6) { const sc = this.toScreen(sp); ctx.strokeStyle = accent; ctx.lineWidth = 2 * dpr; ctx.beginPath(); ctx.arc(sc[0], sc[1], 7 * dpr, 0, Math.PI * 2); ctx.stroke(); }
      }
      ctx.strokeStyle = col; ctx.fillStyle = alpha(col, 0.25); ctx.lineWidth = 2 * dpr; ctx.setLineDash([6 * dpr, 4 * dpr]);
      const d = this.drag;
      if (d?.mode === 'prim' && d.at && d.moved) {
        const pr = this.primFromDrag(d.at, this.snapPoint(this.mouse)).prim;
        path(primitiveOutline(pr)); ctx.fill(); ctx.stroke();
        ctx.setLineDash([]); ctx.fillStyle = ink; ctx.font = `${11 * dpr}px sans-serif`; ctx.textAlign = 'left';
        const sc = this.toScreen(this.mouse);
        ctx.fillText(pr.type === 'ellipse' && Math.abs(pr.w - pr.l) < 0.05 ? `r ${(pr.w / 2).toFixed(0)} mm` : `${pr.w.toFixed(0)} × ${pr.l.toFixed(0)} mm`, sc[0] + 10, sc[1] + 16);
      } else if (d?.mode === 'rect' && d.at && d.moved) {
        const b2 = this.snapPoint(this.mouse), a2 = d.at;
        path([a2, [b2[0], a2[1]], b2, [a2[0], b2[1]]]); ctx.fill(); ctx.stroke();
        ctx.setLineDash([]); ctx.fillStyle = ink; ctx.font = `${11 * dpr}px sans-serif`; ctx.textAlign = 'left';
        const sc = this.toScreen(b2); ctx.fillText(`${Math.abs(b2[0] - a2[0]).toFixed(0)} × ${Math.abs(b2[1] - a2[1]).toFixed(0)} mm`, sc[0] + 10, sc[1] + 16);
      } else if (d?.mode === 'lasso' && d.trail && d.moved) {
        path(d.trail); ctx.fill(); ctx.stroke();
      } else if (this.draft?.length) {
        const k = AREA_KINDS[this.areaKind], penning = d?.mode === 'pen';
        // while pulling a handle the curve ends at the point being placed; otherwise it follows the mouse
        const pts = penning ? this.draft : [...this.draft, this.snapPoint(this.mouse, undefined, this.areaKind === 'road' || this.areaKind === 'trail')];
        const hs = penning ? this.draftHandles : [...this.draftHandles, null];
        const shown = k.curve && pts.length >= 2 ? bezierPath(pts, hs, k.shape === 'polygon' && pts.length >= 3) : pts;
        if (k.shape === 'path') {
          ctx.setLineDash([]); ctx.globalAlpha = 0.6; line(shown); ctx.lineWidth = Math.max(2, (this.areaKind === 'river' ? riverWidthDefault(cat.ratio) : this.areaKind === 'trail' ? trailWidthDefault(cat.ratio) : laneW(this.areaLanes)) * this.scale); ctx.stroke(); ctx.globalAlpha = 1;
        } else { path(shown); ctx.fill(); ctx.stroke(); }
        ctx.setLineDash([]);
        this.draft.forEach((q, i) => {
          const sc = this.toScreen(q), h = this.draftHandles[i];
          if (h) for (const o of h) { const e2 = this.toScreen([q[0] + o[0], q[1] + o[1]]); ctx.strokeStyle = col; ctx.lineWidth = 1 * dpr; ctx.beginPath(); ctx.moveTo(sc[0], sc[1]); ctx.lineTo(e2[0], e2[1]); ctx.stroke(); ctx.fillStyle = col; ctx.beginPath(); ctx.arc(e2[0], e2[1], 3 * dpr, 0, Math.PI * 2); ctx.fill(); }
          ctx.fillStyle = col; ctx.beginPath(); ctx.arc(sc[0], sc[1], 4 * dpr, 0, Math.PI * 2); ctx.fill();
        });
      }
      ctx.setLineDash([]);
    }
    this.drawWarnings(dpr);
  }

  /** Warning badges drawn last frame (screen px), for the hover tooltip. */
  private warnBadges: { x: number; y: number; r: number; text: string }[] = [];

  /**
   * Warnings highlighted where they are: a glow along each line (a bridge's deck, a road, a track
   * piece) and a ring round each point, red for errors and amber for warnings, with a "!" badge that
   * names the warning on hover. The one the pointer is over in the warnings list is drawn strongest.
   */
  private drawWarnings(dpr: number) {
    const { ctx, app } = this;
    this.warnBadges = [];
    if (!app.showWarnings) return;
    const list = app.warnings.filter((w) => w.where && ((w.where.lines?.some((l) => l.length) ?? false) || (w.where.points?.length ?? 0) > 0));
    if (!list.length) return;
    const focus = app.warnFocus;
    const css = getComputedStyle(document.documentElement), hex = (n: string, f: string) => { const c = css.getPropertyValue(n).trim(); return /^#[0-9a-f]{6}$/i.test(c) ? c : f; };
    const bad = hex('--bad', '#d62828'), warn = hex('--warn', '#f08c00');
    const colour = (w: { level: string }) => (w.level === 'bad' ? bad : warn);
    const rgba = (c: string, a: number) => { const n = parseInt(c.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
    // (the focused one last, over the rest)
    const order = [...list.filter((w) => !focus || w.text !== focus.text), ...list.filter((w) => focus && w.text === focus.text)];
    for (const w of order) {
      const c = colour(w), on = !!focus && w.text === focus.text, dim = !!focus && !on;
      // (wider than a road, so it reads round one and not just as a tint on it)
      const halo = Math.max((on ? 22 : 16) * dpr, (on ? 48 : 38) * (160 / this.app.cat.ratio) * this.scale);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const l of w.where!.lines ?? []) {
        if (!l.length) continue;
        ctx.beginPath(); l.forEach((p, i) => { const q = this.toScreen(p); if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
        if (l.length === 1) { const q = this.toScreen(l[0]); ctx.lineTo(q[0] + 0.01, q[1]); }
        ctx.strokeStyle = rgba(c, dim ? 0.1 : on ? 0.45 : 0.3); ctx.lineWidth = halo; ctx.stroke();
        ctx.strokeStyle = `rgba(255,255,255,${dim ? 0.3 : 0.9})`; ctx.lineWidth = (on ? 5 : 4) * dpr; ctx.stroke();
        ctx.setLineDash([7 * dpr, 4 * dpr]); ctx.strokeStyle = rgba(c, dim ? 0.35 : 1); ctx.lineWidth = (on ? 3 : 2.5) * dpr; ctx.stroke(); ctx.setLineDash([]);
      }
      for (const p of w.where!.points ?? []) {
        const q = this.toScreen(p), r = (on ? 15 : 11) * dpr;
        ctx.beginPath(); ctx.arc(q[0], q[1], r, 0, Math.PI * 2);
        ctx.fillStyle = rgba(c, dim ? 0.08 : 0.22); ctx.fill();
        ctx.strokeStyle = rgba(c, dim ? 0.35 : 1); ctx.lineWidth = (on ? 3 : 2) * dpr; ctx.stroke();
      }
      // the badge: on the point, or partway along the first line
      const first = w.where!.points?.[0] ?? (() => { const l = (w.where!.lines ?? []).find((x) => x.length)!; return l[Math.floor(l.length / 2)]; })();
      const b = this.toScreen(first), br = (on ? 10 : 8) * dpr, bx = b[0] + 10 * dpr, by = b[1] - 10 * dpr;
      ctx.globalAlpha = dim ? 0.45 : 1;
      ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5 * dpr; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = `700 ${(on ? 13 : 11) * dpr}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('!', bx, by + 0.5 * dpr); ctx.textBaseline = 'alphabetic'; ctx.globalAlpha = 1;
      this.warnBadges.push({ x: bx, y: by, r: br + 2 * dpr, text: w.text });
    }
  }

  /** The warning whose badge is under a screen point (canvas px), if any. */
  warningAt(x: number, y: number): string | null {
    for (let i = this.warnBadges.length - 1; i >= 0; i--) { const b = this.warnBadges[i]; if (Math.hypot(x - b.x, y - b.y) <= b.r) return b.text; }
    return null;
  }

  /** Plan marks for a bridge's style: supports across the deck and a pattern along its edges. */
  private drawBridgeStyle(sb: StyledBridge, pier: number, ink: string, line: (pts: Vec2[]) => void) {
    const ctx = this.ctx, dpr = window.devicePixelRatio || 1, p = sb.path, cum = cumLength(p.line);
    const across = (d: number, out: number) => { const f = frameAt(p, cum, d); line([[f.p[0] + f.n[0] * (p.left + out), f.p[1] + f.n[1] * (p.left + out)], [f.p[0] - f.n[0] * (p.right + out), f.p[1] - f.n[1] * (p.right + out)]]); ctx.stroke(); };
    ctx.strokeStyle = ink; ctx.lineCap = 'butt';
    ctx.globalAlpha = 0.7;
    if (p.style === 'girder' || p.style === 'truss') { ctx.lineWidth = Math.max(3 * dpr, pier * this.scale); for (const d of sb.supports) across(d, 5); }
    else if (p.style === 'trestle') { ctx.lineWidth = Math.max(1.5 * dpr, 2 * this.scale); for (const d of sb.supports) across(d, 4); }
    else { ctx.lineWidth = Math.max(2.5 * dpr, 6 * this.scale); for (const d of sb.supports) across(d, 2); }
    ctx.globalAlpha = 1;
    ctx.lineWidth = Math.max(1 * dpr, 1.2 * this.scale);
    const L = cum[cum.length - 1];
    const side = (o: (f: ReturnType<typeof frameAt>, k: number) => number, n: number, d0: number, d1: number) => {
      const pts: Vec2[] = [];
      for (let k = 0; k <= n; k++) { const f = frameAt(p, cum, d0 + ((d1 - d0) * k) / n), oo = o(f, k); pts.push([f.p[0] + f.n[0] * oo, f.p[1] + f.n[1] * oo]); }
      line(pts); ctx.stroke();
    };
    if (p.style === 'truss') {
      const n = Math.max(2, Math.round(L / 20));
      side((_, k) => (k % 2 ? p.left : p.left - 2 * p.parapet), n, 0, L);
      side((_, k) => (k % 2 ? -p.right : -p.right + 2 * p.parapet), n, 0, L);
    } else if (p.style === 'girder') {
      ctx.lineWidth = Math.max(2.5 * dpr, 2.5 * this.scale);
      line(offsetPolyline(p.line, p.left + 1)); ctx.stroke(); line(offsetPolyline(p.line, -p.right - 1)); ctx.stroke();
    } else if (p.style === 'viaduct') {
      const stops = [sb.from, ...sb.supports, sb.to];
      for (let k = 0; k + 1 < stops.length; k++) {
        side((_, t) => p.left + 1.5 + 3 * Math.sin((Math.PI * t) / 8), 8, stops[k], stops[k + 1]);
        side((_, t) => -p.right - 1.5 - 3 * Math.sin((Math.PI * t) / 8), 8, stops[k], stops[k + 1]);
      }
    }
    if (L * this.scale > 60 * dpr) {
      // on the right of the deck, away from a bridge object's own label
      const f = frameAt(p, cum, L / 2), o = -p.right - (14 * dpr) / Math.max(this.scale, 1e-6);
      const s = this.toScreen([f.p[0] + f.n[0] * o, f.p[1] + f.n[1] * o]);
      ctx.fillStyle = ink; ctx.font = `${10 * dpr}px sans-serif`; ctx.textAlign = 'center';
      ctx.fillText(STYLE_NAMES[p.style], s[0], s[1]);
    }
  }

  /** Heights along a graded track: "+N mm" at each joint where the grade changes, with the grade either side. */
  private drawGradeLabels(wps: WorldPiece[], ink: string, _line: (pts: Vec2[]) => void) {
    const ctx = this.ctx, dpr = window.devicePixelRatio || 1, r = this.app.rise;
    if (this.scale < 0.25) return;
    const seen: Vec2[] = [];
    ctx.font = `${9 * dpr}px sans-serif`; ctx.textAlign = 'left'; ctx.fillStyle = ink;
    wps.forEach((w, k) => w.paths.forEach((seg, pi) => {
      const L = segLength(seg); if (L <= 0) return;
      const z0 = riseOnPath(r, k, pi, 0), z1 = riseOnPath(r, k, pi, 1), g = ((z1 - z0) / L) * 100;
      const start = sampleSeg(seg, 1e9)[0];
      if (seen.some((q) => Math.hypot(q[0] - start.x, q[1] - start.y) < 2)) return;
      seen.push([start.x, start.y]);
      const s = this.toScreen([start.x, start.y]);
      ctx.beginPath(); ctx.arc(s[0], s[1], 2.5 * dpr, 0, Math.PI * 2); ctx.fill();
      ctx.fillText(`+${z0.toFixed(1)}${Math.abs(g) > 0.05 ? ` ${g > 0 ? '↗' : '↘'}${Math.abs(g).toFixed(1)}%` : ''}`, s[0] + 4 * dpr, s[1] - 4 * dpr);
    }));
  }

  /** Save the current 2D measurement as a pinned dimension. */
  pinMeasure() {
    if (!this.measure) return;
    const g = this.app.preview?.fittedGrid ?? this.app.terrain;
    const { a, b } = this.measure;
    this.app.edit(['measure'], (p) => p.measurements.push({ id: uid('dim'), a: [a[0], a[1], sample(g, a[0], a[1])], b: [b[0], b[1], sample(g, b[0], b[1])], inMap: true }));
    this.measure = null;
  }
}

function pointInPoly(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

