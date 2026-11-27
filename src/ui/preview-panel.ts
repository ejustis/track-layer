import type { App } from './state';
import type { TrainSim } from '../sim/sim';
import { el, h3, hint, numRow, chkRow, btn } from './forms';
import { defaultPreview, trainLength, PreviewSettings, TrainSettings } from '../sim/train';

type Nodes = (Node | null)[];

export interface PreviewHost { app: App; sim: TrainSim; render: () => void; extra?: () => Nodes; goTo?: (tab: 'fit') => void }

/** Status line for the route ahead of the train, and why it stopped if it did. */
export function routeText(app: App, sim: TrainSim): { text: string; level: 'good' | 'warn' | 'bad' | 'muted' } {
  const net = sim.ensure();
  if (!net || !net.edges.length) return { text: 'Place some track first (Track tab).', level: 'muted' };
  const name = (pi: number) => `Turnout ${net.turnouts.indexOf(pi) + 1}`;
  if (sim.stop) {
    return sim.stop.kind === 'end'
      ? { text: 'Stopped: the train reached an open end of track. Reverse it, or join the track.', level: 'bad' }
      : { text: `Stopped: ${name(sim.stop.turnout)} is set against the train. Throw it and press Play, or reverse.`, level: 'bad' };
  }
  const a = sim.ahead();
  if (!a) return { text: '', level: 'muted' };
  const m = (mm: number) => (mm >= 1000 ? `${(mm / 1000).toFixed(2)} m` : `${mm.toFixed(0)} mm`);
  const via = a.facing.length ? ` via ${[...new Set(a.facing)].map(name).join(', ')}` : '';
  if (a.outcome === 'loop') return { text: `Route ahead loops back here in ${m(a.distance)}${via}.`, level: 'good' };
  if (a.outcome === 'end') return { text: `Route ahead ends at an open end in ${m(a.distance)}${via}.`, level: 'warn' };
  if (a.outcome === 'against') return { text: `Route ahead runs into ${name(a.turnout!)}, set against the train, in ${m(a.distance)}.`, level: 'bad' };
  return { text: `Route ahead runs more than ${m(a.distance)}${via}.`, level: 'good' };
}

export function previewTab(h: PreviewHost): Nodes {
  const { app, sim } = h, ratio = app.cat.ratio;
  const ps = (app.project.preview ??= defaultPreview(ratio));
  const setP = (fn: (q: PreviewSettings) => void, refit = false) => { app.edit(['sim'], (p) => fn(p.preview ??= defaultPreview(ratio)), false); if (refit) sim.refit(); };
  const setT = (fn: (q: TrainSettings) => void) => setP((q) => fn(q.train), true);
  const net = sim.ensure();
  const st = routeText(app, sim);
  const sel = app.selection?.kind === 'piece' ? (app.selection as { id: string }).id : null;
  const t = ps.train;
  const out: Nodes = [
    h3('Train'),
    el('div', { class: 'btns' },
      btn(sim.playing ? 'Pause' : 'Play', () => { sim.setPlaying(!sim.playing); h.render(); }, 'primary'),
      btn('Reverse', () => { sim.reverse(); h.render(); }),
      btn(sel ? 'Put train on selected piece' : 'Put train back on the track', () => { sim.placeOn(sel); h.render(); }, '', 'Select a piece in the 2D plan first to choose where the train starts')),
    el('div', { class: st.level, role: 'status' }, st.text),
    numRow('Speed', t.speedKmh, (v) => setT((q) => { q.speedKmh = Math.min(300, Math.max(5, v)); }), { unit: 'scale km/h' }),
    numRow('Cars', t.carCount, (v) => setT((q) => { q.carCount = Math.min(30, Math.max(0, Math.round(v))); }), {}),
    numRow('Locomotive length', t.locoLength, (v) => setT((q) => { q.locoLength = Math.max(20, v); }), { unit: 'mm' }),
    numRow('Car length', t.carLength, (v) => setT((q) => { q.carLength = Math.max(20, v); }), { unit: 'mm' }),
    numRow('Body width', t.width, (v) => setT((q) => { q.width = Math.max(5, v); }), { unit: 'mm' }),
    numRow('Height above rail', t.height, (v) => setT((q) => { q.height = Math.max(5, v); }), { unit: 'mm' }),
    numRow('Bogie centres', Math.round(t.bogieRatio * 100), (v) => setT((q) => { q.bogieRatio = Math.min(0.95, Math.max(0.2, v / 100)); }), { unit: '% of length', hint: 'Long cars with bogies far from the ends swing out more on curves.' }),
    numRow('Coupler gap', t.gap, (v) => setT((q) => { q.gap = Math.max(0, v); }), { unit: 'mm' }),
    el('div', { class: 'muted' }, `Train length ${(trainLength(t) / 10).toFixed(1)} cm (${((trainLength(t) * ratio) / 1000).toFixed(0)} scale m)`),
    el('div', { class: 'btns' }, btn('Reset to defaults', () => setP((q) => { q.train = defaultPreview(ratio).train; }, true))),
    h3('View'),
    chkRow('See through the terrain', ps.xray, (v) => setP((q) => { q.xray = v; }), 'Shows the train inside tunnels.'),
    chkRow('Follow the train', ps.chase, (v) => setP((q) => { q.chase = v; })),
    h3('Turnouts'),
  ];
  if (!net || !net.turnouts.length) out.push(el('div', { class: 'muted' }, 'This layout has no turnouts.'));
  else {
    out.push(el('div', { class: 'list' }, ...net.turnouts.map((pi, n) => {
      const wp = net.wps[pi], id = wp.placed.id, r = ps.routes[id] ?? 0;
      const seg = (label: string, v: number) => el('button', { class: r === v ? 'active' : '', onclick: () => { if (r !== v) sim.toggleTurnout(id); } }, label);
      return el('div', { class: 'item turnout-row' }, el('span', {}, el('strong', {}, `Turnout ${n + 1}`), el('span', { class: 'muted' }, ` ${wp.placed.piece}`)),
        el('div', { class: 'seg' }, seg('Straight', 0), seg('Diverging', 1)));
    })), hint('Or click a turnout’s marker in the 3D view to throw it: green is straight, amber is diverging. The highlighted line shows where the train will go.'));
  }
  out.push(...clearanceSection(h));
  if (h.extra) out.push(...h.extra());
  return out;
}

/** Does the train fit through every tunnel? Per tunnel, with a one-click fix for the bore width. */
function clearanceSection(h: PreviewHost): Nodes {
  const { app, sim } = h;
  const out: Nodes = [h3('Tunnel clearance')];
  const rep = sim.clearance();
  if (!app.preview) { out.push(el('div', { class: 'muted' }, app.previewState.running ? 'Waiting for the fit preview…' : 'Turn on the fit preview (Fit tab) to check the tunnels.')); return out; }
  if (!rep || !rep.tunnels.length) { out.push(el('div', { class: 'muted' }, 'No tunnels on this layout.')); return out; }
  const f = app.project.fit, t = sim.settings.train;
  const r = (R: number) => (Number.isFinite(R) ? `R${R.toFixed(0)}` : 'straight');
  out.push(el('div', { class: rep.ok ? 'good' : 'bad' }, rep.ok ? 'The train fits through every tunnel.' : 'Some tunnels need attention (shown red on the plan and in 3D).'));
  out.push(el('ul', { class: 'clearance-list' }, ...rep.tunnels.map((x) => {
    const lines: string[] = [];
    lines.push(x.fits
      ? `fits: the ${x.needBy} needs ${x.need.toFixed(1)} mm each side of the centre on ${r(x.radius)}, the bore gives ${x.bore.toFixed(1)} mm`
      : `too tight: the ${x.needBy} needs ${x.need.toFixed(1)} mm each side of the centre on ${r(x.radius)}, but the bore gives only ${x.bore.toFixed(1)} mm`);
    if (x.tooTall) lines.push(`the train (${t.height} mm) is taller than the bore allows (${app.cat.constants.clearance.height} mm)`);
    if (x.thinRoof) lines.push(`roof only ${Math.max(0, x.roof).toFixed(1)} mm thick (minimum ${f.roofMin} mm)`);
    const bad = !x.fits || x.tooTall || x.thinRoof;
    return el('li', { class: bad ? 'bad' : '' }, el('strong', {}, `Tunnel ${x.index + 1}`), ` (${x.length.toFixed(0)} mm): `, lines.join('; '), '.');
  })));
  const btns: Node[] = [];
  if (rep.fixMargin !== null) {
    btns.push(btn(`Widen the bores (clearance margin ${f.clearanceMargin} → ${rep.fixMargin} mm)`, () => app.edit(['settings'], (q) => { q.fit.clearanceMargin = rep.fixMargin!; }), 'primary'));
  }
  if (rep.tunnels.some((x) => x.thinRoof)) btns.push(btn('Go to tunnel settings', () => h.goTo?.('fit')));
  if (btns.length) out.push(el('div', { class: 'btns' }, ...btns));
  out.push(hint('On a curve the middle of a long car swings inwards and its ends swing outwards, so it needs more room than on a straight. The bore is the clearance width plus the clearance margin on each side.'));
  return out;
}
