import { Pose, Vec2, rot, normAngle, DEG } from '../core';
import type { PieceDef } from '../catalog/catalog';

/** A centreline segment of a piece, in some frame. */
export type PathSeg =
  | { type: 'line'; start: Pose; length: number }
  | { type: 'arc'; start: Pose; radius: number; angle: number }; // angle signed: + = left (CCW)

export interface PieceGeom {
  /** Connection points: position + OUTWARD facing heading. Endpoint 0 is the piece origin. */
  ends: Pose[];
  /** Centreline routes through the piece (turnouts have two). */
  paths: PathSeg[];
  /** Points that need a wire hole: feeders and turnout motors. */
  wirePoints: { p: Vec2; kind: 'feeder' | 'motor' }[];
}

/** Geometry of a piece in its local frame. mirror flips across the x axis (left curve -> right curve). */
export function pieceGeom(def: PieceDef, mirror = false, roadbedWidth = 25): PieceGeom {
  const m = mirror ? -1 : 1;
  const o: Pose = { x: 0, y: 0, h: 0 };
  const ends: Pose[] = [{ x: 0, y: 0, h: 180 }];
  const paths: PathSeg[] = [];
  const wirePoints: PieceGeom['wirePoints'] = [];
  switch (def.kind) {
    case 'straight': {
      ends.push({ x: def.length, y: 0, h: 0 });
      paths.push({ type: 'line', start: o, length: def.length });
      if (def.feeder) wirePoints.push({ p: [def.length / 2, 0], kind: 'feeder' });
      break;
    }
    case 'curve': {
      const a = def.angle * m;
      ends.push(arcEnd(o, def.radius, a));
      paths.push({ type: 'arc', start: o, radius: def.radius, angle: a });
      if (def.feeder) wirePoints.push({ p: [arcEnd(o, def.radius, a / 2).x, arcEnd(o, def.radius, a / 2).y], kind: 'feeder' });
      break;
    }
    case 'turnout': {
      // Hand is part of the piece; mirroring a turnout is done by swapping to its counterpart part.
      const s = def.hand === 'L' ? 1 : -1;
      ends.push({ x: def.length, y: 0, h: 0 });
      ends.push(arcEnd(o, def.divRadius, def.divAngle * s));
      paths.push({ type: 'line', start: o, length: def.length });
      paths.push({ type: 'arc', start: o, radius: def.divRadius, angle: def.divAngle * s });
      const ms = def.motorSide === 'L' ? 1 : -1;
      wirePoints.push({ p: [22, ms * (roadbedWidth / 2 + 6)], kind: 'motor' });
      break;
    }
    case 'crossing': {
      const L = def.length, a = def.angle;
      const c: Vec2 = [L / 2, 0];
      const d = rot([L / 2, 0], a);
      ends.push({ x: L, y: 0, h: 0 });
      ends.push({ x: c[0] - d[0], y: c[1] - d[1], h: normAngle(a + 180) });
      ends.push({ x: c[0] + d[0], y: c[1] + d[1], h: a });
      paths.push({ type: 'line', start: o, length: L });
      paths.push({ type: 'line', start: { x: c[0] - d[0], y: c[1] - d[1], h: a }, length: L });
      break;
    }
  }
  return { ends, paths, wirePoints };
}

/** End pose of an arc starting at `start` (heading = travel direction). */
export function arcEnd(start: Pose, radius: number, angle: number): Pose {
  const sgn = Math.sign(angle) || 1;
  const cx = start.x - sgn * radius * Math.sin(start.h * DEG);
  const cy = start.y + sgn * radius * Math.cos(start.h * DEG);
  const h1 = start.h + angle;
  return {
    x: cx + sgn * radius * Math.sin(h1 * DEG),
    y: cy - sgn * radius * Math.cos(h1 * DEG),
    h: normAngle(h1),
  };
}

export function segLength(s: PathSeg): number {
  return s.type === 'line' ? s.length : Math.abs(s.angle * DEG) * s.radius;
}

/** Pose at distance d along a segment. */
export function segPoseAt(s: PathSeg, d: number): Pose {
  if (s.type === 'line') {
    return { x: s.start.x + d * Math.cos(s.start.h * DEG), y: s.start.y + d * Math.sin(s.start.h * DEG), h: s.start.h };
  }
  const a = (d / s.radius / DEG) * Math.sign(s.angle);
  return arcEnd(s.start, s.radius, a);
}

/** Sample a segment every `step` mm (always includes both ends). */
export function sampleSeg(s: PathSeg, step = 5): Pose[] {
  const L = segLength(s);
  const n = Math.max(1, Math.ceil(L / step));
  const out: Pose[] = [];
  for (let i = 0; i <= n; i++) out.push(segPoseAt(s, (L * i) / n));
  return out;
}

export interface Transform { x: number; y: number; rot: number }

export function applyPose(t: Transform, p: Pose): Pose {
  const [x, y] = rot([p.x, p.y], t.rot);
  return { x: x + t.x, y: y + t.y, h: normAngle(p.h + t.rot) };
}

export function applyPt(t: Transform, p: Vec2): Vec2 {
  const [x, y] = rot(p, t.rot);
  return [x + t.x, y + t.y];
}

export function transformSeg(t: Transform, s: PathSeg): PathSeg {
  return { ...s, start: applyPose(t, s.start) } as PathSeg;
}

/** Transform that puts local end `local` onto world open end `target` (facing each other). */
export function snapTransform(local: Pose, target: Pose): Transform {
  const r = normAngle(target.h + 180 - local.h);
  const [x, y] = rot([local.x, local.y], r);
  return { x: target.x - x, y: target.y - y, rot: r };
}
