import type { App } from '../ui/state';
import { Network, buildNetwork, lookAhead, LookAhead, Heading } from '../track/network';
import { checkClearance, ClearanceReport, near } from './clearance';
import { levelsFor } from '../terrain/fit';
import { TrainState, StopReason, placeTrain, advance, reverseTrain, vehiclePoses, VehiclePose, trainLength, mmPerSecond, defaultPreview, PreviewSettings } from './train';

/** Runs the Preview tab's train: keeps the track network in step with the layout and moves the train. */
export class TrainSim {
  net: Network | null = null;
  state: TrainState | null = null;
  playing = false;
  stop: StopReason | null = null;
  /** Called when something the panel shows changes (not every frame). */
  onChange: () => void = () => {};
  /** Called when the head moves onto another piece (cheap status updates while running). */
  onMove: () => void = () => {};
  private netVersion = -1;
  private aheadCache: { key: string; value: LookAhead | null } | null = null;
  private clearCache: { preview: unknown; key: string; value: ClearanceReport } | null = null;

  constructor(private app: App) {}

  get settings(): PreviewSettings { return (this.app.project.preview ??= defaultPreview(this.app.cat.ratio)); }
  get length(): number { return trainLength(this.settings.train); }
  private get keep(): number { return this.length + 60; }

  /** Rebuild the network after a layout change, keeping the train on the same piece when possible. */
  ensure(): Network | null {
    const app = this.app;
    if (this.netVersion === app.layoutVersion && this.net) return this.net;
    const old = this.net, oldState = this.state;
    this.net = buildNetwork(app.cat, app.project.layout);
    this.netVersion = app.layoutVersion;
    this.aheadCache = null;
    // forget the settings of turnouts that have been removed
    const ids = new Set(app.project.layout.pieces.map((x) => x.id)), routes = this.settings.routes;
    for (const id of Object.keys(routes)) if (!ids.has(id)) delete routes[id];
    this.state = null;
    if (old && oldState && this.net.edges.length) {
      const head = oldState.trail[oldState.trail.length - 1], e = old.edges[head.edge];
      const id = old.wps[e.piece]?.placed.id;
      const ne = this.net.edges.find((x) => this.net!.wps[x.piece].placed.id === id && x.path === e.path);
      if (ne) this.state = placeTrain(this.net, { edge: ne.id, dir: head.dir }, Math.min(oldState.s, ne.length), this.length, this.settings.routes);
    }
    if (!this.state) this.placeDefault();
    return this.net;
  }

  private placeDefault() {
    const net = this.net;
    this.stop = null;
    if (!net || !net.edges.length) { this.state = null; return; }
    // start on the longest plain run so the train is easy to see
    const e = [...net.edges].filter((x) => !net.turnouts.includes(x.piece)).sort((a, b) => b.length - a.length)[0] ?? net.edges[0];
    this.state = placeTrain(net, { edge: e.id, dir: 1 }, e.length, this.length, this.settings.routes);
  }

  /** Put the head on a placed piece (by id), facing along its first route. */
  placeOn(pieceId: string | null) {
    const net = this.ensure(); if (!net) return;
    const e = net.edges.find((x) => net.wps[x.piece].placed.id === pieceId);
    this.stop = null;
    if (!e) this.placeDefault();
    else this.state = placeTrain(net, { edge: e.id, dir: 1 }, e.length, this.length, this.settings.routes);
    this.aheadCache = null;
    this.onChange();
  }

  /** Re-lay the train after its length changes. */
  refit() {
    const net = this.ensure(); if (!net || !this.state) return;
    const head = this.state.trail[this.state.trail.length - 1];
    this.state = placeTrain(net, head, this.state.s, this.length, this.settings.routes);
  }

  setPlaying(v: boolean) {
    this.ensure();
    if (v && this.stop) this.stop = null; // try again (e.g. after throwing the turnout)
    this.playing = v && !!this.state;
    this.onChange();
  }

  reverse() {
    const net = this.ensure(); if (!net || !this.state) return;
    this.state = reverseTrain(net, this.state, this.length);
    this.stop = null; this.aheadCache = null;
    this.onChange();
  }

  /** Advance by real time; returns true if the train moved. */
  tick(dt: number): boolean {
    if (!this.playing) return false;
    const net = this.ensure(); if (!net || !this.state) { this.playing = false; return false; }
    const ds = mmPerSecond(this.settings.train.speedKmh, this.app.cat.ratio) * Math.min(dt, 0.1);
    const r = advance(net, this.state, ds, this.settings.routes, this.keep);
    this.state = r.state;
    if (r.entered.length) { this.aheadCache = null; this.onMove(); }
    if (r.stop) { this.stop = r.stop; this.playing = false; this.onChange(); }
    return true;
  }

  head(): Heading | null { return this.state ? this.state.trail[this.state.trail.length - 1] : null; }

  poses(): VehiclePose[] {
    const net = this.ensure();
    return net && this.state ? vehiclePoses(net, this.state, this.settings.train) : [];
  }

  /** Route ahead of the head (cached until the head enters a new edge or a turnout is thrown). */
  ahead(): LookAhead | null {
    const net = this.ensure(), h = this.head();
    if (!net || !h || !this.state) return null;
    const key = `${this.netVersion}:${h.edge}:${h.dir}:${JSON.stringify(this.settings.routes)}`;
    if (this.aheadCache?.key !== key) this.aheadCache = { key, value: lookAhead(net, h, this.state.s, this.settings.routes) };
    return this.aheadCache.value;
  }

  /** Tunnel clearance for the current train against the latest fit preview (null until there is one). */
  clearance(): ClearanceReport | null {
    const app = this.app, fit = app.preview?.fit, net = this.ensure();
    if (!fit || !net) return null;
    const key = `${this.netVersion}:${JSON.stringify(this.settings.train)}:${JSON.stringify(app.project.fit)}`;
    if (this.clearCache?.preview !== app.preview || this.clearCache.key !== key) {
      const f = app.project.fit;
      this.clearCache = { preview: app.preview, key, value: checkClearance(net, fit, app.preview!.fittedGrid, levelsFor(app.cat, f), app.cat.constants.clearance.height, f.roofMin, f.clearanceMargin, this.settings.train) };
    }
    return this.clearCache.value;
  }

  /** Is this vehicle in a tunnel section that's too tight for it? */
  vehicleTight(p: VehiclePose): boolean {
    const c = this.clearance(); if (!c) return false;
    const pts = p.vehicle.loco ? c.tight.loco : c.tight.car;
    return pts.length > 0 && near(pts, p.x, p.y, p.vehicle.length / 2);
  }

  /** Throw a turnout (by placed-piece id). Saved with the project but not an undo step. */
  toggleTurnout(id: string) {
    const cur = this.settings.routes[id] ?? 0;
    this.app.edit(['sim'], (p) => { (p.preview ??= defaultPreview(this.app.cat.ratio)).routes[id] = cur ? 0 : 1; }, false);
    this.aheadCache = null;
    this.onChange();
  }
}
