import { describe, it, expect } from 'vitest';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import { applyAreas, roadProfiles } from '../src/scenery/flatten';
import { Area, newArea, primitiveOutline, roadLine, projectOnPolyline, trailDig } from '../src/scenery/areas';
import { applyLandforms } from '../src/scenery/landforms';
import { windTrail, steepestAlong, SWITCHBACK_GRADE, CLIFF } from '../src/scenery/switchbacks';

/** A hillside rising northwards at 40 % between y = 150 and y = 250, flat above and below. */
function hill() {
  const g = makeGrid(600, 400, 1, 0, 0, 10);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 10 + 0.4 * Math.min(100, Math.max(0, j - 150));
  return g;
}
const trail = (pts: [number, number][], extra: Partial<Area> = {}): Area => ({ ...newArea('t', 'trail', pts, 160, 1), curve: undefined, ...extra });

describe('hiking paths leave the hills alone', () => {
  it('only change the ground under and right beside themselves, even straight up a mesa', () => {
    const base = makeGrid(600, 400, 1, 0, 0, 10);
    const mesa = { ...newArea('m', 'mesa', primitiveOutline({ type: 'ellipse', cx: 300, cy: 200, w: 160, l: 120, rot: 0 }), 160, 1), curve: undefined, rough: 0 };
    const g = applyLandforms(base, [mesa], 160);
    const t = trail([[300, 20], [300, 200], [300, 380]]);
    const out = applyAreas(g, [t], 30);
    const dig = trailDig(t);
    // outside the path (and its short banks) nothing moves: where it climbs the cliff band it cuts a
    // narrow cleft and builds steps at its foot, within its own width
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
      const k = j * g.nx + i;
      if (Math.abs(i - 300) > 4 + dig * 3 + 3) expect(Math.abs(out.h[k] - g.h[k])).toBeLessThan(1e-3);
    }
    // the top of the mesa is still there, under the path
    expect(sample(out, 300, 200)).toBeGreaterThan(sample(g, 300, 200) - dig - 1.2);
  });
  it('follow the ground they are given: tunnel mountains raised after the scenery included', () => {
    const flat = makeGrid(400, 200, 1, 0, 0, 10), raised = makeGrid(400, 200, 1, 0, 0, 10);
    for (let j = 0; j < raised.ny; j++) for (let i = 150; i < 250; i++) raised.h[j * raised.nx + i] = 60;
    const t = trail([[20, 100], [380, 100]]);
    const prof = roadProfiles(flat, [t], 160, 1, undefined, raised).get('t')!;
    const mid = prof.z[Math.floor(prof.z.length / 2)];
    expect(mid).toBeGreaterThan(55);
  });
});

describe('switchbacks', () => {
  it('wind a path straight up a steep slope into hairpins at the switchback grade', () => {
    const g = hill();
    const t = trail([[300, 60], [300, 340]]);
    expect(steepestAlong(g, roadLine(t))).toBeGreaterThan(0.35);
    const r = windTrail(g, t);
    expect(r.hairpins).toBeGreaterThan(1);
    // ends where it was drawn
    expect(r.pts[0]).toEqual([300, 60]);
    expect(r.pts[r.pts.length - 1]).toEqual([300, 340]);
    // climbs gently: only the hairpin bends (which face up the slope for a moment) are steeper
    let steep = 0, total = 0;
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(L / 4));
      for (let k = 0; k < n; k++) {
        const p = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n] as [number, number], q = [a[0] + ((b[0] - a[0]) * (k + 1)) / n, a[1] + ((b[1] - a[1]) * (k + 1)) / n] as [number, number];
        const gr = Math.abs(sample(g, q[0], q[1]) - sample(g, p[0], p[1])) / (L / n);
        total++; if (gr > SWITCHBACK_GRADE * 1.6) steep++;
      }
    }
    expect(steep / total).toBeLessThan(0.15);
    void steepestAlong;
    // and stays in its corridor round the line drawn
    const line: [number, number][] = [[300, 60], [300, 340]];
    for (const p of r.pts) expect(Math.abs(projectOnPolyline(line, p[0], p[1]).lateral)).toBeLessThan(60);
  });
  it('leave gentle paths and cliffs alone', () => {
    const g = makeGrid(600, 400, 1, 0, 0, 10);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 10 + 0.05 * j;
    expect(windTrail(g, trail([[300, 60], [300, 340]])).hairpins).toBe(0);
    const c = makeGrid(600, 400, 1, 0, 0, 10);
    for (let j = 0; j < c.ny; j++) for (let i = 0; i < c.nx; i++) c.h[j * c.nx + i] = 10 + (CLIFF + 1) * Math.min(20, Math.max(0, j - 200));
    expect(windTrail(c, trail([[300, 60], [300, 340]])).hairpins).toBe(0);
  });
});

describe('road switchbacks (toggle)', () => {
  it('a road with switchbacks on follows a wound route; its drawn line stays; off goes back', async () => {
    const { updateRoutes, routeHairpins } = await import('../src/scenery/switchbacks');
    const { turnRadius, drawnLine, hasRoute } = await import('../src/scenery/areas');
    const { radius3, resample } = await import('../src/scenery/curves');
    const { roadProfile, steepestGrade, roadGrade } = await import('../src/scenery/flatten');
    const big = makeGrid(900, 500, 1, 0, 0, 10);
    for (let j = 0; j < big.ny; j++) for (let i = 0; i < big.nx; i++) big.h[j * big.nx + i] = 10 + 0.4 * Math.min(100, Math.max(0, j - 180));
    const road = { ...newArea('r', 'road', [[450, 60], [450, 440]], 160, 1, 1), curve: undefined, switchbacks: true };
    const drawn = JSON.stringify(road.pts);
    expect(updateRoutes([road], big, 160, 'x')).toBe(true);
    expect(hasRoute(road)).toBe(true);
    expect(JSON.stringify(road.pts)).toBe(drawn);
    expect(routeHairpins.get('r')!).toBeGreaterThan(0);
    // everything uses the route
    expect(roadLine(road).length).toBeGreaterThan(drawnLine(road).length);
    // the same inputs: no work, no change
    expect(updateRoutes([road], big, 160, 'x')).toBe(false);
    // hairpins no tighter than the road can turn
    const R = turnRadius(road), fine = resample(roadLine(road), 2);
    let tight = Infinity;
    for (let i = 2; i + 2 < fine.length; i++) tight = Math.min(tight, radius3(fine[i - 2], fine[i], fine[i + 2]));
    expect(tight).toBeGreaterThan(R * 0.8);
    // a road straight up the hill has to cut and fill a lot to hold its grade; wound, far less
    const { roadEarthworks } = await import('../src/scenery/flatten');
    const ew = (a: typeof road) => { const e = roadEarthworks(big, a); return Math.max(e.cut, e.fill); };
    expect(ew(road)).toBeLessThan(ew({ ...road, switchbacks: false }) * 0.5);
    expect(steepestGrade(roadProfile(big, road, 1))).toBeLessThanOrEqual(roadGrade(road) * 1.05 + 0.002);
    // switched off: the route goes, the road follows its drawn line again
    road.switchbacks = false as unknown as true;
    expect(updateRoutes([road], big, 160, 'x')).toBe(true);
    expect(road.route).toBeUndefined();
    expect(JSON.stringify(roadLine(road))).toBe(JSON.stringify(drawnLine(road)));
  });
});

describe('a path up a mesa', () => {
  it('winds up the talus and climbs the cliff band in a walkable stepped cleft, leaving the rest of the mesa alone', async () => {
    const { updateRoutes } = await import('../src/scenery/switchbacks');
    const { TRAIL_STAIR } = await import('../src/scenery/flatten');
    const base = makeGrid(700, 500, 1, 0, 0, 16);
    const mesa = { ...newArea('m', 'mesa', primitiveOutline({ type: 'ellipse', cx: 350, cy: 330, w: 220, l: 160, rot: 0 }), 160, 1), curve: undefined, rough: 0 };
    const g = applyLandforms(base, [mesa], 160);
    const t = { ...trail([[350, 40], [350, 200], [350, 330]]), switchbacks: true as const };
    updateRoutes([t], g, 160, 'x');
    const out = applyAreas(g, [t], 30);
    // along the path's centre line every 2 mm: never steeper than the stair grade (plus a little for its bumps)
    const line = roadLine(t);
    let worst = 0, prev: number | null = null, prevP: [number, number] | null = null;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / 2));
      for (let k = 0; k <= n; k++) {
        const p: [number, number] = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n], z = sample(out, p[0], p[1]);
        if (prev !== null && prevP) { const d = Math.hypot(p[0] - prevP[0], p[1] - prevP[1]); if (d > 1.5) { worst = Math.max(worst, Math.abs(z - prev) / d); prev = z; prevP = p; } }
        else { prev = z; prevP = p; }
      }
    }
    expect(worst).toBeLessThan(TRAIL_STAIR * 1.6);
    // it reaches the top
    expect(sample(out, 350, 330)).toBeGreaterThan(sample(g, 350, 330) - 3);
    // and away from the path the mesa is exactly as it was
    let moved = 0;
    for (let j = 0; j < g.ny; j += 3) for (let i = 0; i < g.nx; i += 3) {
      const k = j * g.nx + i, x = i * g.cell, y = j * g.cell;
      const pr = projectOnPolyline(line, x, y);
      if (Math.hypot(pr.lateral, pr.beyond) > 20 && Math.abs(out.h[k] - g.h[k]) > 1e-3) moved++;
    }
    expect(moved).toBe(0);
  });
});

describe('switchbacks on long lines over rough hills', () => {
  it('never get stuck circling: the route reaches the end without a straight jump, at a sane length', async () => {
    const { generateTerrain, defaultNoise } = await import('../src/terrain/noise');
    const { drawnLine, polylineLength } = await import('../src/scenery/areas');
    const g = generateTerrain(1600, 1000, 2, { ...defaultNoise, maxHeight: 160, baseHeight: 12, seed: 3 });
    const pts: [number, number][] = [[60, 80], [500, 900], [900, 120], [1300, 880], [1540, 100]];
    for (const kind of ['trail', 'road'] as const) {
      // (on this ground both used to loop in one place until the step limit: a route ~40 times the line)
      const a: Area = { ...newArea(kind, kind, pts, 160, 1), curve: undefined, switchbacks: true };
      const L = polylineLength(drawnLine(a)), r = windTrail(g, a, 160);
      expect(polylineLength(r.pts)).toBeLessThan(8 * L);
      expect(r.hairpins).toBeLessThan(120);
      const n = r.pts.length, last = Math.hypot(r.pts[n - 1][0] - r.pts[n - 2][0], r.pts[n - 1][1] - r.pts[n - 2][1]);
      expect(last).toBeLessThan(150); // (the old runaway ended in a straight line across the board)
    }
  });
});

describe('switchbacks steer by the drawn line, not the ground underfoot', () => {
  const crossings = (P: number[][]) => {
    const o = (p: number[], q: number[], r: number[]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    let n = 0;
    for (let i = 1; i < P.length; i++) for (let j = i + 2; j < P.length; j++)
      if (o(P[i - 1], P[i], P[j - 1]) * o(P[i - 1], P[i], P[j]) < 0 && o(P[j - 1], P[j], P[i - 1]) * o(P[j - 1], P[j], P[i]) < 0) n++;
    return n;
  };
  it('a curving road over rough hills winds in its corridor: no loops round knolls, no dives into hollows', async () => {
    const { generateTerrain, defaultNoise } = await import('../src/terrain/noise');
    const { drawnLine, polylineLength, turnRadius } = await import('../src/scenery/areas');
    // (a layout where the old walk circled a knoll and wandered off the board)
    const g = generateTerrain(813, 813, 1.75, { ...defaultNoise, baseHeight: 12, maxHeight: 80, mountainMask: 0.85, octaves: 5, ridge: 0.8, roughness: 0.35, scale: 150, seed: 457920 });
    const a: Area = { ...newArea('r', 'road', [[812.2, 339.4], [739.9, 352.1], [651.0, 305.1], [581.7, 194.6], [487.8, 238.5], [317.6, 205.4]], 160, 1, 1), curve: true, width: 25, lanes: 1, switchbacks: true };
    const line = drawnLine(a), r = windTrail(g, a, 160);
    expect(r.hairpins).toBeGreaterThan(0);
    expect(polylineLength(r.pts)).toBeLessThan(3 * polylineLength(line));
    expect(crossings(r.pts)).toBe(0);
    for (const p of r.pts) {
      expect(Math.abs(projectOnPolyline(line, p[0], p[1]).lateral)).toBeLessThan(175 / 2 + 2 * turnRadius(a));
      expect(p[0]).toBeLessThanOrEqual(813); expect(p[1]).toBeGreaterThanOrEqual(0);
    }
    // At a 10 % grade a hairpin falls by a bend in the line, where the line's direction swings round:
    // its legs must stay apart (they used to close into a V, 19 mm apart on a 25 mm road)
    const { roadLine: rl, corridor } = await import('../src/scenery/areas');
    const { updateRoutes } = await import('../src/scenery/switchbacks');
    const steep = { ...a, grade: 10 } as Area;
    updateRoutes([steep], g, 160, 'g10');
    const built = rl(steep), cum = [0];
    for (let i = 1; i < built.length; i++) cum.push(cum[i - 1] + Math.hypot(built[i][0] - built[i - 1][0], built[i][1] - built[i - 1][1]));
    const w = corridor(steep).road, apart = 1.5 * Math.PI * turnRadius(steep) + w;
    let gap = Infinity;
    for (let i = 0; i < built.length; i++) for (let j = i + 1; j < built.length; j++) if (cum[j] - cum[i] > apart) gap = Math.min(gap, Math.hypot(built[i][0] - built[j][0], built[i][1] - built[j][1]));
    expect(gap).toBeGreaterThan(w * 1.15);
  });
  it('roads and paths drawn over random hills never cross themselves', async () => {
    const { generateTerrain, defaultNoise } = await import('../src/terrain/noise');
    let seed = 99; const r = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
    for (let t = 0; t < 4; t++) {
      const g = generateTerrain(900, 900, 1.75, { ...defaultNoise, baseHeight: 12, maxHeight: 80 + r() * 100, seed: Math.floor(r() * 1e6) });
      for (let q = 0; q < 5; q++) {
        const pts: [number, number][] = [[150 + r() * 600, 150 + r() * 600]];
        let ang = r() * 2 * Math.PI;
        for (let m = 0; m < 3; m++) { ang += (r() - 0.5) * 1.6; const l = pts[pts.length - 1]; pts.push([Math.max(40, Math.min(860, l[0] + Math.cos(ang) * 200)), Math.max(40, Math.min(860, l[1] + Math.sin(ang) * 200))]); }
        const a: Area = { ...newArea('x', q % 2 ? 'road' : 'trail', pts, 160, 1, 1), curve: q % 3 ? true : undefined, switchbacks: true };
        expect(crossings(windTrail(g, a, 160).pts)).toBe(0);
      }
    }
  });
});
