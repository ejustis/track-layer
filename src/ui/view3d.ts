import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { trackBridges, roadBridgesStyled, deckPieces, deckHulls, supportHulls, Hull } from '../pipeline/bridgestyles';
import { riseOnPath } from '../terrain/grade';
import type { App } from './state';
import { desertColour } from './theme';
import type { TriMesh } from '../geometry/mesh';
import { corridor, extrudeBetween, manifoldFromTriMesh, heightfieldSolid } from '../geometry/mesh';
import { uid, Vec3 } from '../core';
import { time } from '../perf';
import { worldPieces } from '../track/layout';
import { sampleSeg } from '../track/geometry';
import type { Warning } from './warnings';
import { levelsFor, bridgeSettings } from '../terrain/fit';
import { unpackMesh } from '../project/store';
import { transformPoint, modelFootprint } from './modelutil';
import type { Part } from '../pipeline/build';
import { sample, HeightGrid, slopeAt } from '../terrain/heightgrid';
import { AREA_KINDS, AreaKind, corridor as roadCorridor, offsetPolyline, centroid, roadLine, areaPath, projectOnPolyline, areaOutline, labelPoint, isRoad, isRiver, isTrail, trailHalfWidths, isLandform } from '../scenery/areas';
import type { Vec2 } from '../core';
import type { TrainSim } from '../sim/sim';
import { roadJunctions } from '../scenery/junctions';
import { riverOf, waterLevelsCached, fallShape } from '../scenery/flatten';
import type { VehiclePose } from '../sim/train';
import { segPoseAt, segLength } from '../track/geometry';

export type Tool3D = 'orbit' | 'distance' | 'angle' | 'bbox' | 'gap';

const MAT = {
  terrain: new THREE.MeshStandardMaterial({ color: 0x8aa66b, roughness: 0.95, flatShading: false, side: THREE.DoubleSide }),
  terrainDesert: new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.97, side: THREE.DoubleSide }),
  tile: new THREE.MeshStandardMaterial({ color: 0xc9c2b4, roughness: 0.8, side: THREE.DoubleSide }),
  lid: new THREE.MeshStandardMaterial({ color: 0xb08d57, roughness: 0.8, side: THREE.DoubleSide }),
  part: new THREE.MeshStandardMaterial({ color: 0x5f8fbf, roughness: 0.7, side: THREE.DoubleSide }),
  track: new THREE.MeshStandardMaterial({ color: 0x555555, roughness: 0.6 }),
  add: new THREE.MeshStandardMaterial({ color: 0x2a9d8f, roughness: 0.7, transparent: true, opacity: 0.85 }),
  sub: new THREE.MeshStandardMaterial({ color: 0xe76f51, roughness: 0.7, transparent: true, opacity: 0.45 }),
  board: new THREE.MeshStandardMaterial({ color: 0x6b4f3a, roughness: 0.9 }),
  bad: new THREE.MeshBasicMaterial({ color: 0xff2020 }),
  bridge: new THREE.MeshStandardMaterial({ color: 0x8d939e, roughness: 0.75, side: THREE.DoubleSide }),
};

export class View3D {
  renderer = new THREE.WebGLRenderer({ antialias: true });
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(40, 1, 1, 20000);
  controls: OrbitControls;
  tool: Tool3D = 'orbit';
  showTiles = true;
  /** Scenery outlines and names drawn on the built tiles. */
  showMarkers = true;
  private markerLabels: HTMLDivElement[] = [];
  explode = 0;
  section: { on: boolean; axis: 'x' | 'y'; at: number } = { on: false, axis: 'x', at: 0 };
  scaleUnits = false;
  onReadout: (s: string) => void = () => {};
  private groups = { terrain: new THREE.Group(), track: new THREE.Group(), models: new THREE.Group(), parts: new THREE.Group(), overlay: new THREE.Group(), board: new THREE.Group(), areas: new THREE.Group(), routes: new THREE.Group(), train: new THREE.Group(), markers: new THREE.Group(), bridges: new THREE.Group(), warnings: new THREE.Group() };
  private plane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  private ray = new THREE.Raycaster();
  private picks: { p: THREE.Vector3; normal?: THREE.Vector3; obj?: THREE.Object3D }[] = [];
  private labels: HTMLDivElement[] = [];
  private labelHost: HTMLDivElement;
  private dirty = true;
  private visible = false;
  lastMeasure: { a: Vec3; b: Vec3 } | null = null;
  /** Preview tab: the train simulation, and whether the tab is open. */
  sim: TrainSim | null = null;
  previewMode = false;
  /** Vehicles that don't fit the tunnel bore where they are (set by the clearance check). */
  vehicleTight: (v: VehiclePose) => boolean = () => false;
  private trainKey = '';
  private aheadShown: unknown = null;
  private lastFrame = performance.now();
  private downAt: [number, number] = [0, 0];
  private chaseTarget = new THREE.Vector3();

  constructor(private app: App, private host: HTMLElement) {
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.localClippingEnabled = true;
    host.appendChild(this.renderer.domElement);
    this.labelHost = document.createElement('div');
    this.labelHost.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
    host.appendChild(this.labelHost);
    this.camera.up.set(0, 0, 1);
    this.applyTheme();
    window.addEventListener('themechange', () => this.applyTheme());
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-600, -900, 1400); this.scene.add(sun);
    // a dimmer light from below, so the undersides of the tiles (ribs, flat cavity ceilings, holes) show
    // their shape when you orbit underneath; it never reaches faces that point up
    const under = new THREE.DirectionalLight(0xffffff, 1.1); under.position.set(500, 800, -1400); this.scene.add(under);
    for (const g of Object.values(this.groups)) this.scene.add(g);
    new ResizeObserver(() => this.resize()).observe(host);
    this.renderer.domElement.addEventListener('pointermove', (e) => this.onHover(e));
    this.renderer.domElement.addEventListener('pointerdown', (e) => { this.downAt = [e.clientX, e.clientY]; });
    this.renderer.domElement.addEventListener('click', (e) => this.onClick(e));
    app.on((k) => {
      if (k.has('terrain') || k.has('terrain-edit') || k.has('board') || k.has('preview') || k.has('project')) this.rebuildTerrain();
      if (k.has('layout') || k.has('project') || k.has('settings')) this.rebuildTrack();
      if (k.has('preview') || k.has('layout') || k.has('project') || k.has('settings') || k.has('build')) this.rebuildBridges();
      if (k.has('models') || k.has('project')) this.rebuildModels();
      if (this.previewMode && (k.has('sim') || k.has('layout') || k.has('project') || k.has('settings') || k.has('preview'))) { this.applyXray(); this.rebuildRoutes(); this.rebuildTrain(); }
      if (k.has('areas') || k.has('project') || k.has('preview') || k.has('terrain') || k.has('terrain-edit') || k.has('board')) this.rebuildAreas();
      if (k.has('build') || k.has('project')) this.rebuildParts();
      else if (k.has('areas') || k.has('models')) this.rebuildMarkers();
      if (k.has('measure') || k.has('project')) this.rebuildOverlay();
      if (k.has('preview') || k.has('build') || k.has('terrain') || k.has('project')) this.rebuildWarnings();
      this.dirty = true;
    });
    const loop = () => {
      requestAnimationFrame(loop);
      const now = performance.now(), dt = (now - this.lastFrame) / 1000;
      this.lastFrame = now;
      if (!this.visible) return;
      if (this.previewMode && this.sim) this.animateTrain(dt);
      this.controls.update();
      // the board slab hides the tiles' undersides: leave it out while looking from below the board
      this.groups.board.visible = this.camera.position.z > 0;
      this.renderer.render(this.scene, this.camera);
      this.updateLabels();
    };
    loop();
  }

  /** Match the scene background and measurement colours to the page theme. */
  applyTheme() {
    const css = getComputedStyle(document.documentElement);
    this.scene.background = new THREE.Color(css.getPropertyValue('--canvas').trim() || '#eef1f5');
    this.measureColor = new THREE.Color(css.getPropertyValue('--measure').trim() || '#0a9396').getHex();
    this.rebuildOverlay();
    this.rebuildAreas();
  }
  private measureColor = 0x0a9396;

  setVisible(v: boolean) {
    this.visible = v;
    if (v && this.dirty) {
      this.rebuildTerrain(); this.rebuildTrack(); this.rebuildBridges(); this.rebuildModels(); this.rebuildParts(); this.rebuildOverlay(); this.rebuildAreas();
      this.dirty = false;
      if (!this.framed) this.frame();
    }
    this.resize();
  }
  private framed = false;

  /**
   * Turn the camera to a stretch of the board (min and max corners, mm): looking at its middle from the
   * same direction as now, near enough that it fills about half the view.
   */
  focusOn(min: Vec2, max: Vec2) {
    const grid = this.app.build?.fittedGrid ?? this.app.preview?.fittedGrid ?? this.app.terrain;
    const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2, size = Math.max(80, Math.hypot(max[0] - min[0], max[1] - min[1]));
    const target = new THREE.Vector3(cx, cy, sample(grid, cx, cy));
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(target);
    this.camera.position.copy(target.clone().add(dir.multiplyScalar(size * 1.6)));
    this.controls.update();
    this.dirty = true;
  }

  frame() {
    const { w, l } = this.app.boardSize();
    this.controls.target.set(w / 2, l / 2, 0);
    this.camera.position.set(w / 2, -l * 0.9, Math.max(w, l) * 0.9);
    this.camera.far = Math.max(w, l) * 20;
    this.camera.updateProjectionMatrix();
    this.framed = true;
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.renderer.setSize(r.width, r.height, false);
    this.camera.aspect = r.width / r.height;
    this.camera.updateProjectionMatrix();
  }

  private clear(g: THREE.Group) {
    for (const c of [...g.children]) { g.remove(c); (c as THREE.Mesh).geometry?.dispose(); }
  }

  private clipping(): THREE.Plane[] { return this.section.on ? [this.plane] : []; }

  setSection(on: boolean, axis: 'x' | 'y', at: number) {
    this.section = { on, axis, at };
    this.plane.normal.set(axis === 'x' ? -1 : 0, axis === 'y' ? -1 : 0, 0);
    this.plane.constant = at;
    for (const m of Object.values(MAT)) { m.clippingPlanes = this.clipping(); m.needsUpdate = true; }
    this.rebuildOverlay();
  }

  /** Vertices inside the board, by scanline even-odd fill of the board rings (cached per board and grid). */
  private insideMask(nx: number, ny: number, x0: number, y0: number, dx: number, dy: number): Uint8Array {
    const rings = this.app.board.rings;
    const key = `${nx}x${ny}:${x0},${y0}:${dx},${dy}`;
    if (this.maskCache && this.maskCache.board === this.app.board && this.maskCache.key === key) return this.maskCache.mask;
    const mask = new Uint8Array(nx * ny);
    const xs: number[] = [];
    for (let j = 0; j < ny; j++) {
      const y = y0 + j * dy;
      xs.length = 0;
      for (const r of rings) for (let k = 0, m = r.length - 1; k < r.length; m = k++) {
        const [ax, ay] = r[k], [bx, by] = r[m];
        if ((ay > y) !== (by > y)) xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
      }
      xs.sort((p, q) => p - q);
      for (let t = 0; t + 1 < xs.length; t += 2) {
        const i0 = Math.max(0, Math.ceil((xs[t] - x0) / dx)), i1 = Math.min(nx - 1, Math.floor((xs[t + 1] - x0) / dx));
        for (let i = i0; i <= i1; i++) mask[j * nx + i] = 1;
      }
    }
    this.maskCache = { board: this.app.board, key, mask };
    return mask;
  }
  private maskCache: { board: unknown; key: string; mask: Uint8Array } | null = null;
  private terrainMesh: { mesh: THREE.Mesh; key: string; step: number } | null = null;
  private slabBoard: unknown = null;

  rebuildTerrain() {
    if (!this.visible) { this.dirty = true; return; }
    time('3D terrain', () => {
      const app = this.app;
      const grid = app.preview?.fittedGrid ?? app.terrain;
      const step = Math.max(1, Math.ceil(Math.max(grid.nx, grid.ny) / 450));
      const nx = Math.ceil(grid.nx / step), ny = Math.ceil(grid.ny / step);
      const inside = this.insideMask(nx, ny, grid.x0, grid.y0, grid.cell * step, grid.cell * step);
      const desert = app.project.terrain.palette === 'desert';
      const key = `${nx}x${ny}:${grid.cell}:${step}:${grid.x0},${grid.y0}:${desert ? 'd' : 't'}`;
      // desert colours per vertex: by height, steepness and rock strata
      const colourise = (geo: THREE.BufferGeometry) => {
        if (!desert) { geo.deleteAttribute('color'); return; }
        const pos = geo.getAttribute('position') as THREE.BufferAttribute, nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < pos.count; i++) { const z = pos.getZ(i); if (z < lo) lo = z; if (z > hi) hi = z; }
        const span = hi - lo || 1, band = 4 * (160 / app.cat.ratio), col = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
          const z = pos.getZ(i), steep = Math.min(1, Math.max(0, (1 - Math.abs(nrm.getZ(i))) * 2.2));
          const [r, g2, b] = desertColour((z - lo) / span, steep, Math.sin((z / band) * Math.PI * 2));
          col[i * 3] = r / 255; col[i * 3 + 1] = g2 / 255; col[i * 3 + 2] = b / 255;
        }
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      };
      const tm = this.terrainMesh;
      if (tm && tm.key === key && this.maskCache?.mask === inside && tm.mesh.parent) {
        // same lattice: just move the vertices
        const attr = tm.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        const pos = attr.array as Float32Array;
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          pos[(j * nx + i) * 3 + 2] = grid.h[Math.min(grid.ny - 1, j * step) * grid.nx + Math.min(grid.nx - 1, i * step)];
        }
        attr.needsUpdate = true;
        tm.mesh.geometry.computeVertexNormals();
        tm.mesh.geometry.computeBoundingSphere();
        colourise(tm.mesh.geometry);
      } else {
        const g = this.groups.terrain; this.clear(g);
        const pos = new Float32Array(nx * ny * 3);
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          const gi = Math.min(grid.nx - 1, i * step), gj = Math.min(grid.ny - 1, j * step);
          const k = j * nx + i;
          pos[k * 3] = grid.x0 + gi * grid.cell; pos[k * 3 + 1] = grid.y0 + gj * grid.cell; pos[k * 3 + 2] = grid.h[gj * grid.nx + gi];
        }
        const idx: number[] = [];
        for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
          const a = j * nx + i, b = a + 1, c = a + nx + 1, d = a + nx;
          if (inside[a] + inside[b] + inside[c] + inside[d] < 3) continue;
          idx.push(a, b, c, a, c, d);
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setIndex(idx); geo.computeVertexNormals();
        colourise(geo);
        const mesh = new THREE.Mesh(geo, desert ? MAT.terrainDesert : MAT.terrain);
        mesh.name = 'terrain';
        g.add(mesh);
        this.terrainMesh = { mesh, key, step };
      }
      this.groups.terrain.visible = !(this.showTiles && app.build);
      // board slab only changes with the board
      if (this.slabBoard !== app.board) {
        this.clear(this.groups.board);
        const rings = app.board.rings;
        const shape = new THREE.Shape(rings[0].map(([x, y]) => new THREE.Vector2(x, y)));
        for (const r of rings.slice(1)) shape.holes.push(new THREE.Path(r.map(([x, y]) => new THREE.Vector2(x, y))));
        const slab = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 12, bevelEnabled: false }), MAT.board);
        slab.position.z = -12.01;
        slab.name = 'board';
        this.groups.board.add(slab);
        this.slabBoard = app.board;
      }
    });
  }

  rebuildTrack() {
    if (!this.visible) { this.dirty = true; return; }
    const g = this.groups.track; this.clear(g);
    const app = this.app, cat = app.cat;
    const lv = levelsFor(cat, app.project.fit);
    const hw = cat.constants.roadbedWidth / 2;
    const rise = app.preview?.fit.rise ?? app.rise;
    worldPieces(cat, app.project.layout).forEach((wp, wi) => wp.paths.forEach((s, si) => {
      const pts = sampleSeg(s, 4);
      const pos: number[] = []; const idx: number[] = [];
      pts.forEach((p, k) => {
        const nx = -Math.sin((p.h * Math.PI) / 180), ny = Math.cos((p.h * Math.PI) / 180);
        const z = lv.railTop + riseOnPath(rise, wi, si, k / Math.max(1, pts.length - 1));
        pos.push(p.x + nx * hw, p.y + ny * hw, z, p.x - nx * hw, p.y - ny * hw, z);
        if (k) { const a = (k - 1) * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, MAT.track);
      m.userData = { kind: 'track' };
      g.add(m);
    }));
  }

  /** Bridge decks (with parapets) and piers from the fit preview, where the printed decks will go. */
  rebuildBridges() {
    if (!this.visible) { this.dirty = true; return; }
    const g = this.groups.bridges; this.clear(g);
    const fit = this.app.preview?.fit ?? this.app.build?.fit;
    g.visible = !(this.showTiles && this.app.build);
    if (!fit) return;
    // decks and supports in their styles, the same convex pieces the build prints
    const bs = bridgeSettings(this.app.cat, this.app.project.fit);
    const styled = [...trackBridges(fit.bridges ?? [], fit.levels, bs), ...roadBridgesStyled(fit.roadBridges ?? [], bs)];
    const hulls: Hull[] = [];
    for (const sb of styled) {
      for (const pc of deckPieces(sb, 0)) hulls.push(...deckHulls(pc.path, bs));
      hulls.push(...supportHulls(sb.path, bs, sb.from, sb.to, sb.supports, 0));
    }
    const geos: THREE.BufferGeometry[] = [];
    for (const h of hulls) {
      try {
        const geo = new ConvexGeometry(h.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
        geo.deleteAttribute('uv');
        geos.push(geo);
      } catch { /* a degenerate piece: skip it */ }
    }
    if (!geos.length) return;
    const merged = mergeGeometries(geos.map((x) => (x.index ? x.toNonIndexed() : x)), false);
    geos.forEach((x) => x.dispose());
    if (!merged) return;
    merged.computeVertexNormals();
    const m = new THREE.Mesh(merged, MAT.bridge); m.userData = { kind: 'bridge' }; g.add(m);
  }

  /**
   * Scenery areas draped on the (fitted) terrain: coloured ground for every kind, road ribbons with
   * sidewalks, translucent blocks on building plots and scattered low-poly trees in foliage.
   */
  rebuildAreas() {
    if (!this.visible) { this.dirty = true; return; }
    const g = this.groups.areas;
    for (const c of [...g.children]) { g.remove(c); const m = c as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material)?.dispose?.(); }
    const app = this.app, areas = app.project.areas;
    if (!areas.length) return;
    time('3D areas', () => {
      const grid = app.preview?.fittedGrid ?? app.terrain;
      const css = getComputedStyle(document.documentElement);
      const colorOf = (k: AreaKind | 'sidewalk') => new THREE.Color(k === 'sidewalk' ? (css.getPropertyValue('--area-sidewalk').trim() || '#c8c2b6') : (css.getPropertyValue(AREA_KINDS[k].token).trim() || AREA_KINDS[k].color));
      const mat = (c: THREE.Color, opacity = 1) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, transparent: opacity < 1, opacity, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide });
      const ratio = app.cat.ratio, k160 = 160 / ratio;
      const trees: { x: number; y: number; z: number; h: number }[] = [];
      for (const a of areas) {
        if (a.pts.length < (a.shape === 'path' ? 2 : 3)) continue;
        if (a.shape === 'path') {
          const c = roadCorridor(a, ratio);
          const center = densify(roadLine(a, ratio), 4);
          // other roads' carriageways: a sidewalk stops where it would run across one
          const others = areas.filter((o) => isRoad(o) && o.id !== a.id && o.pts.length >= 2).map((o) => ({ line: roadLine(o, ratio), half: roadCorridor(o, ratio).road / 2 }));
          const onOtherRoad = (x: number, y: number) => others.some((o) => { const pr = projectOnPolyline(o.line, x, y); return pr.beyond < 0.5 && Math.abs(pr.lateral) < o.half; });
          // (surface: a fixed height per centre point instead of draping on the ground, for water)
          const strip = (o0: number, o1: number, lift: number, color: THREE.Color, skipOnRoads = false, surface?: number[]) => {
            // three vertices across (both edges and the middle), each draped on the ground a cell inside
            // the edge, so the surface follows the level bed rather than dipping towards the banks
            const inset = Math.min(grid.cell * 1.5, Math.abs(o0 - o1) / 4), dir = Math.sign(o0 - o1) || 1;
            const L = offsetPolyline(center, o0), M = offsetPolyline(center, (o0 + o1) / 2), R = offsetPolyline(center, o1);
            const Ls = offsetPolyline(center, o0 - dir * inset), Rs = offsetPolyline(center, o1 + dir * inset);
            const pos: number[] = [], idx: number[] = [];
            const skip = center.map((_, i) => skipOnRoads && others.length > 0 && (onOtherRoad(L[i][0], L[i][1]) || onOtherRoad(R[i][0], R[i][1])));
            center.forEach((_, i) => {
              if (surface && Number.isFinite(surface[i])) { const z = surface[i] + lift; pos.push(L[i][0], L[i][1], z, M[i][0], M[i][1], z, R[i][0], R[i][1], z); }
              else pos.push(L[i][0], L[i][1], sample(grid, Ls[i][0], Ls[i][1]) + lift, M[i][0], M[i][1], sample(grid, M[i][0], M[i][1]) + lift, R[i][0], R[i][1], sample(grid, Rs[i][0], Rs[i][1]) + lift);
              if (i && !skip[i] && !skip[i - 1]) { const b = (i - 1) * 3; idx.push(b, b + 1, b + 4, b, b + 4, b + 3, b + 1, b + 2, b + 5, b + 1, b + 5, b + 4); }
            });
            const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals();
            const m = new THREE.Mesh(geo, mat(color)); m.userData = { kind: 'area', id: a.id, name: a.name }; g.add(m);
          };
          if (isRiver(a)) {
            // the water at its surface level (the bed below may be dished: see the river's inset)
            const prof = riverOf(app.terrain, areas, a, ratio, app.waterCaps);
            let acc = 0;
            // (near a waterfall the surface follows the fall's shape: it goes over the set-back lip and down the face)
            const fsh = prof.falls.map((f) => ({ f, g: fallShape(f, c.road / 2, ratio) }));
            const surface = center.map((q, i) => {
              if (i) acc += Math.hypot(q[0] - center[i - 1][0], q[1] - center[i - 1][1]);
              let z = interpProfile(prof, acc);
              for (const { f, g: fg } of fsh) {
                const x = (acc - f.s) * prof.downstream + fg.back(0);
                if (x > 0 && x < fg.run) z = f.top - (f.top - f.bottom) * fg.face(x / fg.run);
                else if (x >= fg.run && x < fg.run + fg.maxBack + 1) z = Math.min(z, f.bottom);
              }
              return z;
            });
            strip(c.road / 2, -c.road / 2, 0.2, colorOf('river'), false, surface);
            // waterfalls: a white curtain from the lip down to the pool below
            for (const f of riverOf(app.terrain, areas, a, ratio, app.waterCaps).falls) {
              // the water sheet follows the rock: from the horseshoe lip down the face, tier by tier
              const half = c.road / 2, fs = fallShape(f, half, ratio), dx = Math.cos(f.heading), dy = Math.sin(f.heading);
              const nx = -Math.sin(f.heading), ny = Math.cos(f.heading), NU = 12, NT = 8, pos: number[] = [], idx: number[] = [];
              for (let i = 0; i <= NU; i++) for (let t = 0; t <= NT; t++) {
                const uu = -1 + (2 * i) / NU, bk = fs.back(uu), x = (fs.run * t) / NT - bk;
                pos.push(f.at[0] + nx * half * uu * 0.98 + dx * x, f.at[1] + ny * half * uu * 0.98 + dy * x, f.top + 0.4 - (f.top - f.bottom) * fs.face(t / NT));
                if (i && t) { const p0 = (i - 1) * (NT + 1) + t - 1, p1 = i * (NT + 1) + t - 1; idx.push(p0, p1, p1 + 1, p0, p1 + 1, p0 + 1); }
              }
              const geo = new THREE.BufferGeometry();
              geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
              geo.setIndex(idx); geo.computeVertexNormals();
              const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xf4f8ff, roughness: 0.4, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
              m.userData = { kind: 'area', id: a.id, name: `${a.name} falls` }; g.add(m);
            }
            continue;
          }
          // over a bridge the road runs on its deck, not on the ground below
          const rbs = (app.preview?.fit.roadBridges ?? []).filter((r) => r.road === a.id);
          const deckTop = rbs.length ? center.map((q) => {
            for (const rb of rbs) { const pr = projectOnPolyline(rb.line, q[0], q[1]); if (pr.beyond <= 0 && pr.d2 < 1) { let acc = 0; const cum = rb.line.map((p, i) => (i ? (acc += Math.hypot(p[0] - rb.line[i - 1][0], p[1] - rb.line[i - 1][1])) : 0)); return interpProfile({ s: cum, z: rb.top }, pr.s); } }
            return NaN;
          }) : undefined;
          if (isTrail(a)) {
            // a hiking path: its wandering width, draped on the (bumpy) ground a little inside each edge
            const meshCell = grid.cell * Math.max(1, Math.ceil(Math.max(grid.nx, grid.ny) / 450));
            let acc = 0;
            const pos: number[] = [], idx: number[] = [];
            center.forEach((q, i) => {
              if (i) acc += Math.hypot(q[0] - center[i - 1][0], q[1] - center[i - 1][1]);
              const p0 = center[Math.max(0, i - 1)], p1 = center[Math.min(center.length - 1, i + 1)], L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
              const nx = -(p1[1] - p0[1]) / L, ny = (p1[0] - p0[0]) / L, w = trailHalfWidths(a, ratio, acc);
              const pts: Vec2[] = [[q[0] + nx * w.left, q[1] + ny * w.left], q, [q[0] - nx * w.right, q[1] - ny * w.right]];
              const inner: Vec2[] = [[q[0] + nx * w.left * 0.8, q[1] + ny * w.left * 0.8], q, [q[0] - nx * w.right * 0.8, q[1] - ny * w.right * 0.8]];
              // lifted clear of the terrain mesh, which is coarser than the ground it's sampled from: on a
              // steep slope the mesh's flat triangles stand proud of the true ground by up to slope × spacing
              const lift = 0.25 + Math.min(4, Math.tan((slopeAt(grid, q[0], q[1]) * Math.PI) / 180)) * meshCell * 0.5;
              pts.forEach((p, m) => pos.push(p[0], p[1], (deckTop && Number.isFinite(deckTop[i]) ? deckTop[i] : sample(grid, inner[m][0], inner[m][1])) + lift));
              if (i) { const b = (i - 1) * 3; idx.push(b, b + 1, b + 4, b, b + 4, b + 3, b + 1, b + 2, b + 5, b + 1, b + 5, b + 4); }
            });
            const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals();
            const m = new THREE.Mesh(geo, mat(colorOf('trail'))); m.userData = { kind: 'area', id: a.id, name: a.name }; g.add(m);
            continue;
          }
          strip(c.road / 2, -c.road / 2, 0.3, colorOf('road'), false, deckTop);
          const s = a.sidewalks ?? 'none', sw = colorOf('sidewalk'), curb = 0.6 * k160;
          if (s === 'left' || s === 'both') strip(c.road / 2 + c.sidewalk, c.road / 2, curb, sw, true, deckTop);
          if (s === 'right' || s === 'both') strip(-c.road / 2, -c.road / 2 - c.sidewalk, curb, sw, true, deckTop);
          continue;
        }
        // polygon: triangulate, subdivide and drape
        const outline = areaPath(a);
        // a lake's water is drawn flat at its level (its bed below may be dished: see its inset)
        const lakeLevel = a.kind === 'water' && a.flatten ? waterLevelsCached(app.terrain, areas, ratio, Math.max(2, app.terrain.cell), app.waterCaps).lakes.find((l) => l.id === a.id)?.level : undefined;
        const contour = outline.map(([x, y]) => new THREE.Vector2(x, y));
        const tris = THREE.ShapeUtils.triangulateShape(contour, []);
        const pos: number[] = [];
        const maxEdge = Math.max(4, grid.cell * 3);
        for (const t of tris) subdivide(outline[t[0]], outline[t[1]], outline[t[2]], maxEdge, (p, q, r) => {
          for (const v of [p, q, r]) pos.push(v[0], v[1], lakeLevel !== undefined ? lakeLevel + 0.2 : sample(grid, v[0], v[1]) + (a.kind === 'water' ? 0.2 : 0.35));
        });
        const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.computeVertexNormals();
        const surf = new THREE.Mesh(geo, mat(colorOf(a.kind), a.kind === 'water' ? 0.8 : a.kind === 'foliage' ? 0.9 : isLandform(a) ? 0.45 : 0.85));
        surf.userData = { kind: 'area', id: a.id, name: a.name }; g.add(surf);
        if (a.kind === 'building') {
          const c = centroid(outline);
          const shape = new THREE.Shape(contour);
          const h = 20 * k160;
          const block = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false }), new THREE.MeshStandardMaterial({ color: colorOf('building'), transparent: true, opacity: 0.35, roughness: 0.8, depthWrite: false }));
          block.position.z = sample(grid, c[0], c[1]);
          block.userData = { kind: 'area', id: a.id, name: a.name }; g.add(block);
        }
        if (a.kind === 'foliage') scatterTrees(outline, 18 * k160, grid, k160, trees, (a.id.charCodeAt(a.id.length - 1) * 7919) % 100000);
      }
      // pave each junction: a disc reaching the corners where the roads' edges meet, which neither road's
      // own surface covers
      const roadsHere = areas.filter((r) => isRoad(r) && !isTrail(r) && r.pts.length >= 2);
      for (const j of roadJunctions(roadsHere, ratio)) {
        const half = (id: string) => { const r = roadsHere.find((x) => x.id === id); return r ? roadCorridor(r, ratio).road / 2 : 0; };
        let R: number, c: Vec2 = j.at;
        if (j.kind === 'tee' && j.main) {
          // the mouth's corners sit `bh` either side of the side road, `mh` out from the main road's centre;
          // centring the disc t = bh²/4mh into the side road reaches them without crossing the far edge
          const side = j.roads.find((id) => id !== j.main)!, mh = half(j.main), bh = half(side);
          const sl = roadLine(roadsHere.find((x) => x.id === side)!, ratio);
          const near = Math.hypot(sl[0][0] - j.at[0], sl[0][1] - j.at[1]) < Math.hypot(sl[sl.length - 1][0] - j.at[0], sl[sl.length - 1][1] - j.at[1]);
          const q = near ? sl[Math.min(3, sl.length - 1)] : sl[Math.max(0, sl.length - 4)];
          const dx = q[0] - j.at[0], dy = q[1] - j.at[1], L = Math.hypot(dx, dy) || 1, t = (bh * bh) / (4 * Math.max(mh, 1e-3)) + 0.5;
          c = [j.at[0] + (dx / L) * t, j.at[1] + (dy / L) * t];
          R = mh + t;
        } else {
          const hs = j.roads.map(half).sort((x, y) => y - x);
          R = j.kind === 'cross' ? Math.hypot(hs[0] ?? 0, hs[1] ?? 0) : hs[0] ?? 0; // a join only needs its own width
        }
        const disc = new THREE.CircleGeometry(R, 40);
        const pos = disc.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < pos.count; i++) { const x = pos.getX(i) + c[0], y = pos.getY(i) + c[1]; pos.setXYZ(i, x, y, sample(grid, x, y) + 0.32); }
        disc.computeVertexNormals();
        const m = new THREE.Mesh(disc, mat(colorOf('road'))); m.userData = { kind: 'area', id: j.roads[0], name: 'junction' }; g.add(m);
      }
      if (trees.length) {
        const n = Math.min(trees.length, 4000);
        const cone = new THREE.ConeGeometry(0.32, 1, 7); cone.rotateX(Math.PI / 2); cone.translate(0, 0, 0.5);
        const inst = new THREE.InstancedMesh(cone, new THREE.MeshStandardMaterial({ color: colorOf('foliage').multiplyScalar(0.8), roughness: 0.95, flatShading: true }), n);
        const m4 = new THREE.Matrix4();
        for (let i = 0; i < n; i++) { const t = trees[i]; m4.makeScale(t.h, t.h, t.h).setPosition(t.x, t.y, t.z); inst.setMatrixAt(i, m4); }
        inst.instanceMatrix.needsUpdate = true;
        g.add(inst);
      }
      g.visible = !(this.showTiles && app.build);
    });
  }

  // ---------- Preview tab: train, turnout routes ----------

  /** Enter or leave the Preview tab: shows the train and turnout markers, and pauses the train when leaving. */
  setPreview(on: boolean) {
    this.previewMode = on;
    if (!on && this.sim) this.sim.setPlaying(false);
    this.groups.train.visible = on; this.groups.routes.visible = on;
    this.applyXray();
    if (on) { this.rebuildRoutes(); this.rebuildTrain(); }
  }

  /** See-through terrain so the train shows in tunnels. */
  applyXray() {
    const x = this.previewMode && !!this.app.project.preview?.xray;
    for (const m of [MAT.terrain, MAT.terrainDesert, MAT.tile]) { m.transparent = x; m.opacity = x ? 0.35 : 1; m.depthWrite = !x; m.needsUpdate = true; }
  }

  /** Thin ribbon along a polyline, a little above the rails. */
  private ribbon(pts: Vec2[], width: number, z: number, mat: THREE.Material): THREE.Mesh {
    const pos: number[] = [], idx: number[] = [];
    pts.forEach((p, i) => {
      const q = pts[Math.min(pts.length - 1, i + 1)], o = pts[Math.max(0, i - 1)];
      const dx = q[0] - o[0], dy = q[1] - o[1], L = Math.hypot(dx, dy) || 1, nx = -dy / L * width / 2, ny = dx / L * width / 2;
      pos.push(p[0] + nx, p[1] + ny, z, p[0] - nx, p[1] - ny, z);
      if (i) { const b = (i - 1) * 2; idx.push(b, b + 1, b + 3, b, b + 3, b + 2); }
    });
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals();
    return new THREE.Mesh(geo, mat);
  }

  /** Turnout markers and route colours, plus the route ahead of the train. */
  rebuildRoutes() {
    const g = this.groups.routes;
    for (const c of [...g.children]) { g.remove(c); const m = c as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material)?.dispose?.(); }
    const sim = this.sim, net = sim?.ensure();
    if (!this.previewMode || !sim || !net) return;
    const cat = this.app.cat, lv = levelsFor(cat, this.app.project.fit), k = 160 / cat.ratio;
    const routes = sim.settings.routes;
    const css = getComputedStyle(document.documentElement);
    const accent = new THREE.Color(css.getPropertyValue('--accent').trim() || '#2463eb');
    const on = new THREE.MeshBasicMaterial({ color: accent, depthTest: false, transparent: true, opacity: 0.9 });
    const off = new THREE.MeshBasicMaterial({ color: 0x8a8f98, depthTest: false, transparent: true, opacity: 0.55 });
    const ahead = sim.ahead();
    net.turnouts.forEach((pi, n) => {
      const wp = net.wps[pi], id = wp.placed.id, r = routes[id] ?? 0;
      wp.paths.forEach((seg, k2) => {
        const L = segLength(seg), pts: Vec2[] = [];
        for (let s = 0; s <= L; s += 4) { const p = segPoseAt(seg, s); pts.push([p.x, p.y]); }
        const m = this.ribbon(pts, 3 * k, lv.railTop + 0.8, k2 === r ? on : off); m.renderOrder = 6; g.add(m);
      });
      const motor = wp.wirePoints.find((w) => w.kind === 'motor')?.p ?? [wp.ends[0].x, wp.ends[0].y];
      const against = ahead?.outcome === 'against' && ahead.turnout === pi;
      const marker = new THREE.Mesh(new THREE.CylinderGeometry(5 * k, 5 * k, 8 * k, 20), new THREE.MeshStandardMaterial({ color: against ? 0xd62828 : r ? 0xe9a23b : 0x3d9a50, roughness: 0.5 }));
      marker.rotation.x = Math.PI / 2; marker.position.set(motor[0], motor[1], lv.railTop + this.app.riseAt(motor[0], motor[1]) + 4 * k);
      marker.userData = { kind: 'turnout', id, name: `Turnout ${n + 1}` };
      g.add(marker);
    });
    // tunnel clearance: bore centre lines green where the train fits, red discs where it doesn't
    const rep = sim.clearance(), fit = this.app.preview?.fit;
    if (rep && fit) {
      const okMat = new THREE.MeshBasicMaterial({ color: 0x2f9e44, transparent: true, opacity: 0.7, depthTest: false });
      for (const line of fit.tunnelLines) if (line.length > 1) { const m = this.ribbon(line, 2 * k, lv.boreTop + 1, okMat); m.renderOrder = 4; g.add(m); }
      const bad = [...rep.tight.loco, ...rep.tight.car];
      if (bad.length) {
        const disc = new THREE.CylinderGeometry(lv.boreHalfWidth, lv.boreHalfWidth, 1, 24); disc.rotateX(Math.PI / 2);
        const inst = new THREE.InstancedMesh(disc, new THREE.MeshBasicMaterial({ color: 0xd62828, transparent: true, opacity: 0.35, depthTest: false }), bad.length);
        const m4 = new THREE.Matrix4();
        bad.forEach((p, i) => { m4.makeTranslation(p[0], p[1], lv.boreTop + 1.2); inst.setMatrixAt(i, m4); });
        inst.renderOrder = 5; g.add(inst);
      }
    }
    if (ahead && ahead.points.length > 1) {
      const col = ahead.outcome === 'loop' || ahead.outcome === 'far' ? accent : new THREE.Color(0xd62828);
      const m = this.ribbon(ahead.points, 6 * k, lv.railTop + 0.6, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.45, depthTest: false }));
      m.renderOrder = 5; g.add(m);
      if (ahead.outcome !== 'loop' && ahead.outcome !== 'far') {
        const end = ahead.points[ahead.points.length - 1];
        const stop = new THREE.Mesh(new THREE.SphereGeometry(6 * k, 16, 12), new THREE.MeshBasicMaterial({ color: 0xd62828 }));
        stop.position.set(end[0], end[1], lv.railTop + this.app.riseAt(end[0], end[1]) + 6 * k); g.add(stop);
      }
    }
    this.aheadShown = ahead;
    g.visible = this.previewMode;
  }

  /** Vehicle meshes (rebuilt only when the train's make-up changes). */
  rebuildTrain() {
    const g = this.groups.train, sim = this.sim;
    if (!sim || !this.previewMode) { g.visible = false; return; }
    // rebuild when the make-up changes, or when the train couldn't be placed last time (no track yet)
    const t = sim.settings.train, poses = sim.poses(), key = `${JSON.stringify(t)}:${poses.length}`;
    if (key !== this.trainKey) {
      for (const c of [...g.children]) { g.remove(c); c.traverse((o) => { (o as THREE.Mesh).geometry?.dispose(); }); }
      const k = 160 / this.app.cat.ratio, floor = 3 * k;
      const mk = (len: number, loco: boolean) => {
        const grp = new THREE.Group();
        const h = Math.max(4, t.height - floor);
        const body = new THREE.Mesh(new THREE.BoxGeometry(len - 1, t.width, h), new THREE.MeshStandardMaterial({ color: loco ? 0xc8452c : 0x2f6fb0, roughness: 0.55 }));
        body.position.z = floor + h / 2; body.userData = { part: 'body' };
        const roof = new THREE.Mesh(new THREE.BoxGeometry(len - 6 * k, t.width * 0.7, 1.5 * k), new THREE.MeshStandardMaterial({ color: 0x3a3d44, roughness: 0.7 }));
        roof.position.z = floor + h + 0.7 * k;
        const under = new THREE.Mesh(new THREE.BoxGeometry(len - 8 * k, t.width * 0.6, floor), new THREE.MeshStandardMaterial({ color: 0x222222 }));
        under.position.z = floor / 2;
        grp.add(body, roof, under);
        if (loco) {
          const glass = new THREE.Mesh(new THREE.BoxGeometry(2 * k, t.width * 0.8, h * 0.3), new THREE.MeshStandardMaterial({ color: 0x1b2836, roughness: 0.2 }));
          glass.position.set(len / 2 - 1.5 * k, 0, floor + h * 0.7); grp.add(glass);
        }
        return grp;
      };
      poses.forEach((p) => g.add(mk(p.vehicle.length, p.vehicle.loco)));
      this.trainKey = key;
    }
    this.placeTrain();
    g.visible = true;
  }

  /** Move the vehicle meshes to the train's current position; tint any that don't fit the bore. */
  private placeTrain() {
    const sim = this.sim; if (!sim) return;
    const lv = levelsFor(this.app.cat, this.app.project.fit);
    const poses = sim.poses();
    this.groups.train.children.forEach((grp, i) => {
      const p = poses[i]; if (!p) { grp.visible = false; return; }
      grp.visible = true;
      // on a grade the vehicle sits at the track's height and tips with it
      const z = lv.railTop + this.app.riseAt(p.x, p.y);
      const hx = Math.cos((p.h * Math.PI) / 180), hy = Math.sin((p.h * Math.PI) / 180), half = p.vehicle.length / 2;
      const pitch = Math.atan2(this.app.riseAt(p.x + hx * half, p.y + hy * half) - this.app.riseAt(p.x - hx * half, p.y - hy * half), 2 * half || 1);
      grp.position.set(p.x, p.y, z);
      grp.rotation.set(0, -pitch, (p.h * Math.PI) / 180, 'ZYX');
      const body = grp.children.find((c) => c.userData.part === 'body') as THREE.Mesh | undefined;
      if (body) (body.material as THREE.MeshStandardMaterial).emissive.setHex(this.vehicleTight(p) ? 0xaa0000 : 0x000000);
    });
  }

  private animateTrain(dt: number) {
    const sim = this.sim!;
    if (sim.tick(dt)) this.placeTrain();
    if (sim.ahead() !== this.aheadShown) this.rebuildRoutes();
    if (sim.settings.chase) {
      const p = sim.poses()[0];
      if (p) {
        const k = 160 / this.app.cat.ratio, lv = levelsFor(this.app.cat, this.app.project.fit);
        const hx = Math.cos((p.h * Math.PI) / 180), hy = Math.sin((p.h * Math.PI) / 180);
        const zr = lv.railTop + this.app.riseAt(p.x, p.y);
        this.chaseTarget.set(p.x + hx * 60 * k, p.y + hy * 60 * k, zr + 10 * k);
        const want = new THREE.Vector3(p.x - hx * 220 * k, p.y - hy * 220 * k, zr + 110 * k);
        this.camera.position.lerp(want, Math.min(1, dt * 3));
        this.controls.target.lerp(this.chaseTarget, Math.min(1, dt * 4));
      }
    }
  }

  private meshFromTri(tm: TriMesh, mat: THREE.Material): THREE.Mesh {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(tm.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(tm.indices, 1));
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, mat);
  }

  rebuildModels() {
    if (!this.visible) { this.dirty = true; return; }
    const g = this.groups.models; this.clear(g);
    const app = this.app;
    for (const m of app.project.models.placed) {
      let tm: TriMesh | null = null;
      if (m.shape) tm = shapeMesh(m.shape, m.size);
      else if (m.asset && app.assets.get(m.asset)) tm = unpackMesh(app.assets.get(m.asset)!);
      if (!tm) continue;
      const pos = new Float32Array(tm.positions.length);
      for (let v = 0; v < pos.length; v += 3) { const p = transformPoint(m, [tm.positions[v], tm.positions[v + 1], tm.positions[v + 2]]); pos[v] = p[0]; pos[v + 1] = p[1]; pos[v + 2] = p[2]; }
      const mesh = this.meshFromTri({ positions: pos, indices: tm.indices }, m.mode === 'add' ? MAT.add : MAT.sub);
      mesh.userData = { kind: 'model', id: m.id, name: m.name };
      g.add(mesh);
    }
    g.visible = !(this.showTiles && app.build);
  }

  rebuildParts() {
    if (!this.visible) { this.dirty = true; return; }
    const g = this.groups.parts; this.clear(g);
    const b = this.app.build;
    this.groups.terrain.visible = !(this.showTiles && b);
    this.groups.models.visible = !(this.showTiles && b);
    this.groups.areas.visible = !(this.showTiles && b);
    this.groups.bridges.visible = !(this.showTiles && b);
    this.groups.track.visible = true;
    if (!b || !this.showTiles) return;
    const { w, l } = this.app.boardSize();
    for (const p of b.parts) {
      if (!['tile', 'lid', 'layer', 'model', 'test', 'bridge'].includes(p.kind)) continue;
      const mesh = this.meshFromTri(p.mesh, p.kind === 'bridge' ? MAT.bridge : p.kind === 'lid' ? MAT.lid : p.kind === 'model' || (p.kind === 'test' && p.tile === b.testFit?.b) ? MAT.part : MAT.tile);
      mesh.position.set(-p.offset[0], -p.offset[1], -p.offset[2]);
      if (this.explode) {
        const cx = (p.world.min[0] + p.world.max[0]) / 2 - w / 2, cy = (p.world.min[1] + p.world.max[1]) / 2 - l / 2;
        mesh.position.x += cx * this.explode * 0.15; mesh.position.y += cy * this.explode * 0.15;
        if (p.kind === 'lid' || p.kind === 'bridge') mesh.position.z += this.explode * 30;
      }
      mesh.userData = { kind: 'part', part: p };
      g.add(mesh);
    }
    this.rebuildMarkers();
  }

  /**
   * Scenery markers on the built tiles: each area's outline (a road's includes its sidewalks) and each
   * model's footprint traced on the tile surface in its kind's colour, with its name. Hidden while the
   * parts are exploded, since the outlines are drawn where the tiles sit when assembled.
   */
  rebuildMarkers() {
    const g = this.groups.markers;
    for (const c of [...g.children]) { g.remove(c); const m = c as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material)?.dispose?.(); }
    for (const l of this.markerLabels) l.remove();
    this.markerLabels = [];
    const app = this.app, b = app.build;
    const on = !!(this.visible && b && this.showTiles && this.showMarkers && !this.explode);
    g.visible = on;
    if (!on || !b) { if (!this.visible) this.dirty = true; return; }
    const grid = b.fittedGrid, ratio = app.cat.ratio, k = 160 / ratio;
    const css = getComputedStyle(document.documentElement);
    const colour = (kind: AreaKind) => css.getPropertyValue(AREA_KINDS[kind].token).trim() || AREA_KINDS[kind].color;
    const items: { name: string; kind: AreaKind; loop: Vec2[]; at: Vec2 }[] = [];
    for (const a of app.project.areas) {
      if (a.pts.length < (a.shape === 'path' ? 2 : 3)) continue;
      items.push({ name: a.name, kind: a.kind, loop: areaOutline(a, ratio), at: labelPoint(a) });
    }
    for (const m of app.project.models.placed) {
      const fp = modelFootprint(app, m); if (!fp || fp.length < 3) continue;
      items.push({ name: m.name, kind: m.kind ?? 'other', loop: fp, at: centroid(fp) });
    }
    // roads are dark grey, which barely shows on pale printed tiles: their markers are wider and in a
    // bright road-sign amber instead
    const roadMarker = css.getPropertyValue('--marker-road').trim() || '#f5a300';
    const markColour = (kind: AreaKind) => (kind === 'road' ? roadMarker : colour(kind));
    const width = (kind: AreaKind) => (kind === 'road' ? 2.2 : 1.2) * k;
    for (const it of items) {
      const loop = densify([...it.loop, it.loop[0]], 3);
      const w = width(it.kind);
      const L = offsetPolyline(loop, w / 2), R = offsetPolyline(loop, -w / 2);
      const pos: number[] = [], idx: number[] = [];
      loop.forEach((_, i) => {
        pos.push(L[i][0], L[i][1], sample(grid, L[i][0], L[i][1]) + 0.4, R[i][0], R[i][1], sample(grid, R[i][0], R[i][1]) + 0.4);
        if (i) { const q = (i - 1) * 2; idx.push(q, q + 1, q + 3, q, q + 3, q + 2); }
      });
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(markColour(it.kind)), side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
      mesh.renderOrder = 3;
      g.add(mesh);
      const d = document.createElement('div');
      d.className = 'label3d scenery'; d.textContent = it.name; d.style.borderColor = markColour(it.kind);
      (d as any).world = new THREE.Vector3(it.at[0], it.at[1], sample(grid, it.at[0], it.at[1]) + 4 * k);
      this.labelHost.appendChild(d); this.markerLabels.push(d);
    }
  }

  private warnLabels: HTMLDivElement[] = [];
  /** Called when a warning's badge is clicked (opens its tab and selects what it's about). */
  onWarningClick?: (w: Warning) => void;

  /**
   * Warnings highlighted where they are, laid over the ground and drawn through it (so one inside a
   * mountain or under a bridge still shows): a band along each line and a ring round each point, red
   * for errors and amber for warnings, with a "!" badge that names it on hover and opens it on click.
   */
  rebuildWarnings() {
    const g = this.groups.warnings;
    for (const c of [...g.children]) { g.remove(c); const m = c as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material)?.dispose?.(); }
    for (const l of this.warnLabels) l.remove();
    this.warnLabels = [];
    this.dirty = true;
    const app = this.app;
    if (!app.showWarnings) return;
    const grid = app.build?.fittedGrid ?? app.preview?.fittedGrid ?? app.terrain;
    const k = 160 / app.cat.ratio, lift = 1.5 * k;
    const css = getComputedStyle(document.documentElement);
    const colour = (w: Warning) => (w.level === 'bad' ? css.getPropertyValue('--bad').trim() || '#d62828' : css.getPropertyValue('--warn').trim() || '#f08c00');
    const focus = app.warnFocus;
    const z = (x: number, y: number) => sample(grid, x, y) + lift;
    const mat = (c: string, opacity: number) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c), transparent: true, opacity, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
    const band = (line: Vec2[], w: number, m: THREE.Material, order: number) => {
      const pts = densify(line, 3);
      if (pts.length < 2) return;
      const L = offsetPolyline(pts, w / 2), R = offsetPolyline(pts, -w / 2), pos: number[] = [], idx: number[] = [];
      pts.forEach((p, i) => {
        const h = z(p[0], p[1]);
        pos.push(L[i][0], L[i][1], h, R[i][0], R[i][1], h);
        if (i) { const q = (i - 1) * 2; idx.push(q, q + 1, q + 3, q, q + 3, q + 2); }
      });
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, m); mesh.renderOrder = order; g.add(mesh);
    };
    for (const w of app.warnings) {
      const lines = (w.where?.lines ?? []).filter((l) => l.length), points = [...(w.where?.points ?? [])];
      if (!lines.length && !points.length) continue;
      const c = colour(w), on = !!focus && focus.text === w.text, dim = !!focus && !on, o = dim ? 0.35 : 1;
      for (const l of lines) {
        if (l.length === 1) { points.push(l[0]); continue; }
        // (wider than a road, so it reads round one), with a bright core along the middle
        band(l, (on ? 46 : 36) * k, mat(c, (on ? 0.4 : 0.28) * o), 20);
        band(l, (on ? 3 : 2.2) * k, mat(c, 0.95 * o), 21);
      }
      for (const p of points) {
        const r = (on ? 14 : 10) * k;
        const ring = new THREE.Mesh(new THREE.RingGeometry(r - 1.2 * k, r, 40), mat(c, 0.95 * o));
        const disc = new THREE.Mesh(new THREE.CircleGeometry(r - 1.2 * k, 40), mat(c, 0.25 * o));
        for (const m of [ring, disc]) { m.position.set(p[0], p[1], z(p[0], p[1])); m.renderOrder = 21; g.add(m); }
      }
      const at = points[0] ?? (() => { const l = lines.find((x) => x.length > 1) ?? lines[0]; return l[Math.floor(l.length / 2)]; })();
      const d = document.createElement('div');
      d.className = `label3d warnmark ${w.level}${on ? ' focus' : ''}${dim ? ' dim' : ''}`; d.textContent = '!'; d.title = w.text;
      d.onclick = (e) => { e.stopPropagation(); this.onWarningClick?.(w); };
      (d as any).world = new THREE.Vector3(at[0], at[1], z(at[0], at[1]) + 3 * k);
      this.labelHost.appendChild(d); this.warnLabels.push(d);
    }
  }

  rebuildOverlay() {
    const g = this.groups.overlay; this.clear(g);
    for (const l of this.labels) l.remove();
    this.labels = [];
    const line = (a: Vec3, b: Vec3, color = this.measureColor, text?: string) => {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
      const ln = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, depthTest: false }));
      ln.renderOrder = 10;
      g.add(ln);
      if (text) this.addLabel(text, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
    };
    for (const m of this.app.project.measurements) line(m.a, m.b, this.measureColor, `${m.label ? m.label + ' ' : ''}${this.fmt(Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]))}`);
    if (this.lastMeasure) line(this.lastMeasure.a, this.lastMeasure.b, 0xff7f11, this.fmt(Math.hypot(...[0, 1, 2].map((k) => this.lastMeasure!.b[k] - this.lastMeasure!.a[k]) as [number, number, number])));
    if (this.section.on) this.sliceOutline();
  }

  private addLabel(text: string, at: Vec3) {
    const d = document.createElement('div'); d.className = 'label3d'; d.textContent = text;
    (d as any).world = new THREE.Vector3(...at);
    this.labelHost.appendChild(d); this.labels.push(d);
  }

  private updateLabels() {
    const r = this.renderer.domElement.getBoundingClientRect();
    for (const l of [...this.labels, ...(this.groups.markers.visible ? this.markerLabels : []), ...this.warnLabels]) {
      const v = ((l as any).world as THREE.Vector3).clone().project(this.camera);
      l.style.display = v.z < 1 ? '' : 'none';
      l.style.left = `${((v.x + 1) / 2) * r.width}px`; l.style.top = `${((1 - v.y) / 2) * r.height}px`;
    }
  }

  fmt(mm: number): string {
    const ratio = this.app.cat.ratio;
    return this.scaleUnits ? `${(mm * ratio / 1000).toFixed(2)} scale m (${(mm * ratio / 304.8).toFixed(1)} ft)` : `${mm.toFixed(1)} mm`;
  }

  /** Red outline where the section plane cuts visible meshes. */
  private sliceOutline() {
    const pts: THREE.Vector3[] = [];
    const n = this.plane.normal, c = this.plane.constant;
    const meshes: THREE.Mesh[] = [];
    for (const grp of [this.groups.parts, this.groups.terrain, this.groups.models, this.groups.track]) if (grp.visible) grp.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    const a = new THREE.Vector3(), b = new THREE.Vector3(), cc = new THREE.Vector3();
    for (const m of meshes) {
      const pos = m.geometry.getAttribute('position') as THREE.BufferAttribute;
      const idx = m.geometry.getIndex();
      const nt = idx ? idx.count / 3 : pos.count / 3;
      m.updateMatrixWorld();
      for (let t = 0; t < nt; t++) {
        const ia = idx ? idx.getX(t * 3) : t * 3, ib = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, ic = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        a.fromBufferAttribute(pos, ia).applyMatrix4(m.matrixWorld); b.fromBufferAttribute(pos, ib).applyMatrix4(m.matrixWorld); cc.fromBufferAttribute(pos, ic).applyMatrix4(m.matrixWorld);
        const da = n.dot(a) + c, db = n.dot(b) + c, dc = n.dot(cc) + c;
        const hit: THREE.Vector3[] = [];
        const edge = (p: THREE.Vector3, q: THREE.Vector3, dp: number, dq: number) => { if ((dp > 0) !== (dq > 0)) hit.push(p.clone().lerp(q, dp / (dp - dq))); };
        edge(a, b, da, db); edge(b, cc, db, dc); edge(cc, a, dc, da);
        if (hit.length === 2) pts.push(hit[0], hit[1]);
      }
    }
    if (!pts.length) return;
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const ls = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xff2d2d, depthTest: false }));
    ls.renderOrder = 11;
    this.groups.overlay.add(ls);
  }

  private pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const g of [this.groups.parts, this.groups.terrain, this.groups.models, this.groups.track, this.groups.board]) if (g.visible) out.push(...g.children);
    return out;
  }

  private raycast(e: MouseEvent): THREE.Intersection | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(v, this.camera);
    const hits = this.ray.intersectObjects(this.pickables(), false);
    return hits.find((h) => !this.section.on || this.plane.distanceToPoint(h.point) >= 0) ?? null;
  }

  /** Snap to the nearest triangle corner, track end, model box corner or board corner within 4 mm. */
  private snap(h: THREE.Intersection): THREE.Vector3 {
    const cands: THREE.Vector3[] = [];
    if (h.face && (h.object as THREE.Mesh).geometry) {
      const pos = (h.object as THREE.Mesh).geometry.getAttribute('position') as THREE.BufferAttribute;
      for (const i of [h.face.a, h.face.b, h.face.c]) cands.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(h.object.matrixWorld));
    }
    const cat = this.app.cat, lv = levelsFor(cat, this.app.project.fit);
    for (const wp of worldPieces(cat, this.app.project.layout)) for (const e of wp.ends) cands.push(new THREE.Vector3(e.x, e.y, lv.railTop + this.app.riseAt(e.x, e.y)));
    for (const r of this.app.board.rings) for (const [x, y] of r) cands.push(new THREE.Vector3(x, y, 0));
    let best = h.point.clone(), bd = 4;
    for (const c of cands) { const d = c.distanceTo(h.point); if (d < bd) { bd = d; best = c; } }
    return best;
  }

  private onHover(e: PointerEvent) {
    const h = this.raycast(e);
    if (!h) { this.onReadout(this.toolHint()); return; }
    const lv = levelsFor(this.app.cat, this.app.project.fit);
    const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 0, 1);
    const slope = (Math.acos(Math.min(1, Math.abs(n.z))) * 180) / Math.PI;
    let s = `Height above board ${this.fmt(h.point.z)}\nAbove rail top ${this.fmt(h.point.z - lv.railTop - this.app.riseAt(h.point.x, h.point.y))}\nSlope ${slope.toFixed(1)}°`;
    if (this.picks.length === 1 && this.tool === 'distance') {
      const a = this.picks[0].p, b = this.snap(h);
      s += `\n${this.distText(a, b)}`;
    }
    this.onReadout(`${this.toolHint()}\n${s}`);
  }

  private distText(a: THREE.Vector3, b: THREE.Vector3) {
    const d = a.distanceTo(b), hz = Math.hypot(b.x - a.x, b.y - a.y), vz = b.z - a.z;
    return `Distance ${this.fmt(d)}  horizontal ${this.fmt(hz)}  vertical ${this.fmt(vz)}`;
  }

  toolHint(): string {
    return {
      orbit: 'Drag to orbit, right-drag to pan, scroll to zoom.',
      distance: 'Click two points to measure (snaps to corners, track ends, board).',
      angle: 'Click two faces to measure the angle between them (one face shows its slope).',
      bbox: 'Click a tile, lid or model to see its size and printer fit.',
      gap: 'Click two objects to find the gap between them.',
    }[this.tool];
  }

  private onClick(e: MouseEvent) {
    if (Math.hypot(e.clientX - this.downAt[0], e.clientY - this.downAt[1]) > 5) return; // that was an orbit drag
    if (this.previewMode && this.sim && this.groups.routes.visible) {
      const r = this.renderer.domElement.getBoundingClientRect();
      this.ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
      const hit = this.ray.intersectObjects(this.groups.routes.children.filter((c) => c.userData.kind === 'turnout'), false)[0];
      if (hit) { this.sim.toggleTurnout(hit.object.userData.id); return; }
    }
    if (this.tool === 'orbit') return;
    const h = this.raycast(e); if (!h) return;
    const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : undefined;
    if (this.tool === 'distance') {
      const p = this.snap(h);
      this.picks.push({ p });
      if (this.picks.length === 2) {
        const [a, b] = this.picks.map((q) => q.p);
        this.lastMeasure = { a: [a.x, a.y, a.z], b: [b.x, b.y, b.z] };
        this.onReadout(this.distText(a, b) + '\nUse "Pin measurement" to keep it.');
        this.picks = []; this.rebuildOverlay();
      }
    } else if (this.tool === 'angle') {
      this.picks.push({ p: h.point, normal: n });
      if (this.picks.length === 2) {
        const ang = (this.picks[0].normal!.angleTo(this.picks[1].normal!) * 180) / Math.PI;
        this.onReadout(`Angle between faces ${ang.toFixed(1)}° (between surfaces ${(180 - ang).toFixed(1)}°)`);
        this.picks = [];
      } else this.onReadout(`Face slope ${((Math.acos(Math.min(1, Math.abs(n!.z))) * 180) / Math.PI).toFixed(1)}°. Click a second face.`);
    } else if (this.tool === 'bbox') {
      const box = new THREE.Box3().setFromObject(h.object);
      const sz = box.getSize(new THREE.Vector3());
      const pr = this.app.project.printer;
      const bx = pr.bedX - 2 * pr.margin, by = pr.bedY - 2 * pr.margin;
      const fits = ((sz.x <= bx && sz.y <= by) || (sz.y <= bx && sz.x <= by)) && sz.z <= pr.maxZ;
      const part: Part | undefined = h.object.userData.part;
      const name = part?.name ?? h.object.userData.name ?? h.object.name ?? 'object';
      this.groups.overlay.add(new THREE.Box3Helper(box, fits ? 0x15803d : 0xb91c1c));
      this.onReadout(`${name}: ${sz.x.toFixed(1)} × ${sz.y.toFixed(1)} × ${sz.z.toFixed(1)} mm\n${fits ? 'Fits' : 'Does NOT fit'} the printer (${bx} × ${by} × ${pr.maxZ} mm usable)`);
      if (part) this.app.select({ kind: 'part', name: part.name });
    } else if (this.tool === 'gap') {
      this.picks.push({ p: h.point, obj: h.object });
      if (this.picks.length === 2) { this.gapCheck(this.picks[0].obj!, this.picks[1].obj!); this.picks = []; }
      else this.onReadout('Now click the second object.');
    }
  }

  private toManifold(o: THREE.Object3D) {
    const wasm = this.app.wasm!;
    const m = o as THREE.Mesh;
    const pos = (m.geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    const world = new Float32Array(pos.length);
    const v = new THREE.Vector3();
    m.updateMatrixWorld();
    for (let i = 0; i < pos.length; i += 3) { v.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(m.matrixWorld); world[i] = v.x; world[i + 1] = v.y; world[i + 2] = v.z; }
    const idx = m.geometry.getIndex()!.array;
    return manifoldFromTriMesh(wasm, { positions: world, indices: new Uint32Array(idx) }, true).manifold;
  }

  gapCheck(a: THREE.Object3D, b: THREE.Object3D) {
    if (!this.app.wasm) return;
    try {
      const ma = this.toManifold(a), mb = this.toManifold(b);
      const overlap = ma.intersect(mb).volume();
      const gap = ma.minGap(mb, 50);
      this.onReadout(overlap > 0.01 ? `Objects overlap by ${overlap.toFixed(1)} mm³` : gap >= 50 ? 'Gap is more than 50 mm' : `Gap ${gap.toFixed(2)} mm`);
    } catch (e) { this.onReadout(`Gap check failed: ${(e as Error).message}`); }
  }

  /** Sweep the train's clearance shape along all track and show anything that intrudes. */
  clearanceCheck(): string {
    const app = this.app, wasm = app.wasm;
    if (!wasm) return 'Geometry engine not loaded yet';
    const cat = app.cat, lv = levelsFor(cat, app.project.fit);
    const lines = worldPieces(cat, app.project.layout).flatMap((w) => w.paths.map((s) => sampleSeg(s, 3).map((p) => [p.x, p.y] as [number, number])));
    if (!lines.length) return 'No track';
    let env = extrudeBetween(corridor(wasm, lines, cat.constants.clearance.width / 2), lv.railTop + 0.3, lv.clearanceTop);
    const solids: THREE.Object3D[] = [];
    const built = !!(app.build && this.showTiles);
    const tl = app.preview?.fit.tunnelLines ?? [];
    // before tiles are built, tunnel sections are not bored yet, so leave them out
    if (!built && tl.length) env = env.subtract(extrudeBetween(corridor(wasm, tl, cat.constants.clearance.width / 2 + 2), lv.railTop, lv.clearanceTop + 1));
    // on a grade the envelope climbs with the track
    const rg = app.riseGrid;
    if (rg.max > 0) env = env.refineToLength(4).warp((v) => { v[2] += app.riseAt(v[0], v[1]); });
    const grp = built ? this.groups.parts : this.groups.terrain;
    grp.traverse((o) => { if ((o as THREE.Mesh).isMesh) solids.push(o); });
    if (!(app.build && this.showTiles)) this.groups.models.traverse((o) => { if ((o as THREE.Mesh).isMesh && (o.userData.kind === 'model')) solids.push(o); });
    let total = 0; let count = 0;
    for (const o of solids) {
      try {
        let m;
        if (o.name === 'terrain') {
          // the preview terrain is open; treat it as a height field by extruding down
          m = this.terrainSolid();
          if (!m) continue;
        } else m = this.toManifold(o);
        const hit = m.intersect(env);
        const v = hit.volume();
        if (v > 0.5) {
          total += v; count++;
          const mesh = hit.getMesh();
          const tm = { positions: new Float32Array(mesh.vertProperties.filter((_, i) => i % mesh.numProp < 3)), indices: new Uint32Array(mesh.triVerts) };
          const red = this.meshFromTri(tm, MAT.bad); red.renderOrder = 5;
          this.groups.overlay.add(red);
        }
      } catch { /* skip non-manifold preview meshes */ }
    }
    return count ? `${count} object(s) intrude into the train clearance (${total.toFixed(0)} mm³), shown in red. In a tunnel the bore is cut when tiles are built.` : 'Clear: nothing intrudes into the train clearance';
  }

  /** The fitted terrain as a solid (the preview mesh itself is open). */
  private terrainSolid() {
    const g = this.app.build?.fittedGrid ?? this.app.preview?.fittedGrid;
    if (!g) return null;
    return heightfieldSolid(this.app.wasm!, g, 0, g.nx - 1, 0, g.ny - 1, 0);
  }

  clearPicks() { this.picks = []; this.lastMeasure = null; this.rebuildOverlay(); }

  pinMeasure() {
    if (!this.lastMeasure) return false;
    const m = this.lastMeasure;
    this.app.edit(['measure'], (p) => p.measurements.push({ id: uid('dim'), a: m.a, b: m.b, inMap: true }));
    this.lastMeasure = null;
    return true;
  }
}

/** Triangle mesh of a built-in shape (matches the shapes used in the build). */
export function shapeMesh(shape: string, s: Vec3): TriMesh {
  let geo: THREE.BufferGeometry;
  if (shape === 'cylinder') { geo = new THREE.CylinderGeometry(s[0] / 2, s[0] / 2, s[2], 48); geo.rotateX(Math.PI / 2); geo.scale(1, s[1] / s[0], 1); geo.translate(0, 0, s[2] / 2); }
  else if (shape === 'wedge') {
    const sh = new THREE.Shape([new THREE.Vector2(-s[0] / 2, 0), new THREE.Vector2(s[0] / 2, 0), new THREE.Vector2(-s[0] / 2, s[2])]);
    geo = new THREE.ExtrudeGeometry(sh, { depth: s[1], bevelEnabled: false }); geo.rotateX(Math.PI / 2); geo.translate(0, s[1] / 2, 0);
  } else { geo = new THREE.BoxGeometry(s[0], s[1], s[2]); geo.translate(0, 0, s[2] / 2); }
  const pos = geo.getAttribute('position').array as Float32Array;
  const idx = geo.index ? new Uint32Array(geo.index.array) : new Uint32Array(pos.length / 3).map((_, i) => i);
  return { positions: new Float32Array(pos), indices: idx };
}

/** Points along a polyline no more than `step` apart (keeps the original corners). */
function densify(pts: Vec2[], step: number): Vec2[] {
  const out: Vec2[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/** Split a triangle until no edge is longer than `max`, so a draped surface follows the ground. */
function subdivide(a: Vec2, b: Vec2, c: Vec2, max: number, emit: (a: Vec2, b: Vec2, c: Vec2) => void, depth = 0) {
  const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const m = Math.max(ab, bc, ca);
  if (m <= max || depth > 12) { emit(a, b, c); return; }
  const mid = (p: Vec2, q: Vec2): Vec2 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  if (m === ab) { const d = mid(a, b); subdivide(a, d, c, max, emit, depth + 1); subdivide(d, b, c, max, emit, depth + 1); }
  else if (m === bc) { const d = mid(b, c); subdivide(a, b, d, max, emit, depth + 1); subdivide(a, d, c, max, emit, depth + 1); }
  else { const d = mid(c, a); subdivide(a, b, d, max, emit, depth + 1); subdivide(d, b, c, max, emit, depth + 1); }
}

/** Scatter trees inside a polygon on a jittered grid (seeded, so they stay put between redraws). */
function scatterTrees(poly: Vec2[], spacing: number, grid: HeightGrid, k: number, out: { x: number; y: number; z: number; h: number }[], seed: number) {
  let s = seed || 1;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const inPoly = (x: number, y: number) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  for (let y = Math.min(...ys); y <= Math.max(...ys); y += spacing) for (let x = Math.min(...xs); x <= Math.max(...xs); x += spacing) {
    if (out.length >= 4000) return;
    const px = x + (rnd() - 0.5) * spacing * 0.8, py = y + (rnd() - 0.5) * spacing * 0.8;
    if (!inPoly(px, py)) continue;
    out.push({ x: px, y: py, z: sample(grid, px, py), h: (14 + rnd() * 14) * k });
  }
}

/** Height of a river profile at distance `at` along its centre line. */
function interpProfile(p: { s: number[]; z: number[] }, at: number): number {
  const { s, z } = p;
  if (at <= s[0]) return z[0];
  if (at >= s[s.length - 1]) return z[z.length - 1];
  let lo = 0, hi = s.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= at) lo = m; else hi = m; }
  return z[lo] + ((z[hi] - z[lo]) * (at - s[lo])) / (s[hi] - s[lo] || 1);
}
