import type { Pose } from '../core';
import { Network, Heading, Routes, nextEdge, poseAlong } from '../track/network';

/** The preview train: a locomotive and a number of identical cars. Lengths in mm on the model. */
export interface TrainSettings {
  locoLength: number;
  carCount: number;
  carLength: number;
  /** Bogie (truck) centres as a fraction of the vehicle length. */
  bogieRatio: number;
  width: number;
  /** Top of the body above the rail. */
  height: number;
  /** Gap between vehicles (couplers). */
  gap: number;
  /** Scale speed, km/h. */
  speedKmh: number;
}

export interface PreviewSettings {
  train: TrainSettings;
  /** Turnout routes by placed-piece id: 0 = straight, 1 = diverging. */
  routes: Routes;
  /** Draw the terrain see-through so the train shows in tunnels. */
  xray: boolean;
  /** Camera follows the locomotive. */
  chase: boolean;
}

/** N-scale defaults, scaled for other scales by 160 / ratio. */
export function defaultPreview(ratio: number): PreviewSettings {
  const k = 160 / ratio, r = (v: number) => Math.round(v * k * 10) / 10;
  return {
    train: { locoLength: r(120), carCount: 4, carLength: r(105), bogieRatio: 0.7, width: r(18.5), height: r(25), gap: r(4), speedKmh: 60 },
    routes: {}, xray: false, chase: false,
  };
}

export interface Vehicle { length: number; bogie: number; loco: boolean }

export function vehicles(t: TrainSettings): Vehicle[] {
  const v: Vehicle[] = [{ length: t.locoLength, bogie: t.locoLength * t.bogieRatio, loco: true }];
  for (let i = 0; i < Math.max(0, Math.round(t.carCount)); i++) v.push({ length: t.carLength, bogie: t.carLength * t.bogieRatio, loco: false });
  return v;
}

export function trainLength(t: TrainSettings): number {
  const v = vehicles(t);
  return v.reduce((s, x) => s + x.length, 0) + t.gap * (v.length - 1);
}

/** Scale km/h → model mm/s. */
export const mmPerSecond = (kmh: number, ratio: number) => (kmh * 1e6) / 3600 / ratio;

/**
 * Where the train is: the edges its head has travelled over (oldest first, the head on the last one)
 * and how far the head is into the last edge. The tail follows the same edges, so throwing a turnout
 * under the train never makes it jump.
 */
export interface TrainState { trail: Heading[]; s: number }

export type StopReason = { kind: 'end'; piece: number } | { kind: 'against'; turnout: number };

/** Lengths along the trail, from the head backwards: where a point `back` mm behind the head is. */
export function pointBehind(net: Network, st: TrainState, back: number): { pose: Pose; edge: number; clamped: boolean } {
  let i = st.trail.length - 1, avail = st.s, rem = back;
  while (rem > avail && i > 0) { rem -= avail; i--; avail = net.edges[st.trail[i].edge].length; }
  const clamped = rem > avail;
  const t = clamped ? 0 : avail - rem;
  return { pose: poseAlong(net, st.trail[i], t), edge: st.trail[i].edge, clamped };
}

/** Drop trail edges that are entirely behind the tail. */
function trim(net: Network, st: TrainState, keep: number) {
  let behind = st.s, i = st.trail.length - 1;
  while (i > 0 && behind < keep) { i--; behind += net.edges[st.trail[i].edge].length; }
  if (i > 0) st.trail.splice(0, i);
}

/**
 * Put the train with its head at distance `s` into heading `h`, filling the trail backwards along
 * the track (following the turnouts as set) for the train's length.
 */
export function placeTrain(net: Network, h: Heading, s: number, length: number, routes: Routes): TrainState {
  const trail: Heading[] = [h];
  let have = s;
  let cur: Heading = { edge: h.edge, dir: (h.dir * -1) as 1 | -1 };
  for (let guard = 0; have < length + 10 && guard < 500; guard++) {
    const st = nextEdge(net, cur, routes);
    if (st.kind === 'end') break;
    cur = st.next;
    trail.unshift({ edge: cur.edge, dir: (cur.dir * -1) as 1 | -1 });
    have += net.edges[cur.edge].length;
  }
  return { trail, s };
}

/**
 * Move the head forward `ds` mm. Stops (and reports why) at an open end or at a turnout set
 * against the train; facing turnouts follow their routes.
 */
export function advance(net: Network, st: TrainState, ds: number, routes: Routes, keep: number): { state: TrainState; stop?: StopReason; entered: number[] } {
  const out: TrainState = { trail: [...st.trail], s: st.s + ds };
  const entered: number[] = [];
  for (let guard = 0; guard < 1000; guard++) {
    const head = out.trail[out.trail.length - 1], L = net.edges[head.edge].length;
    if (out.s <= L) break;
    const step = nextEdge(net, head, routes);
    if (step.kind === 'end') { out.s = L; trim(net, out, keep); return { state: out, stop: { kind: 'end', piece: step.piece }, entered }; }
    if (step.kind === 'against') { out.s = L; trim(net, out, keep); return { state: out, stop: { kind: 'against', turnout: step.turnout }, entered }; }
    out.s -= L;
    out.trail.push(step.next);
    entered.push(step.next.edge);
  }
  trim(net, out, keep);
  return { state: out, entered };
}

/** Turn the train round: the tail becomes the head. */
export function reverseTrain(net: Network, st: TrainState, length: number): TrainState {
  let i = st.trail.length - 1, avail = st.s, rem = length;
  while (rem > avail && i > 0) { rem -= avail; i--; avail = net.edges[st.trail[i].edge].length; }
  const tailT = Math.max(0, avail - rem); // tail's distance into trail[i]
  const items = st.trail.slice(i).reverse().map((h) => ({ edge: h.edge, dir: (h.dir * -1) as 1 | -1 }));
  // the head stretch of the old trail now comes first; the old head edge may extend past the old head, which is fine
  return { trail: items, s: net.edges[st.trail[i].edge].length - tailT };
}

export interface VehiclePose { x: number; y: number; h: number; front: Pose; rear: Pose; edges: [number, number]; vehicle: Vehicle; index: number }

/** Body centre and heading of every vehicle, from its two bogie positions on the track. */
export function vehiclePoses(net: Network, st: TrainState, t: TrainSettings): VehiclePose[] {
  const out: VehiclePose[] = [];
  let off = 0;
  vehicles(t).forEach((v, index) => {
    const f = pointBehind(net, st, off + (v.length - v.bogie) / 2);
    const r = pointBehind(net, st, off + (v.length + v.bogie) / 2);
    const h = (Math.atan2(f.pose.y - r.pose.y, f.pose.x - r.pose.x) * 180) / Math.PI;
    out.push({ x: (f.pose.x + r.pose.x) / 2, y: (f.pose.y + r.pose.y) / 2, h: Number.isFinite(h) ? h : f.pose.h, front: f.pose, rear: r.pose, edges: [f.edge, r.edge], vehicle: v, index });
    off += v.length + t.gap;
  });
  return out;
}
