import './ui/style.css';
import { App } from './ui/state';
import { Editor2D } from './ui/editor2d';
import { View3D, Tool3D } from './ui/view3d';
import { Panels } from './ui/panels';
import { el, btn, download } from './ui/forms';
import { getManifold } from './geometry/manifold';
import { loadAutosave } from './project/store';
import { themePicker } from './ui/theme';
import { SidebarLayout } from './ui/layout';
import { icon } from './ui/icons';
import { openChangelog } from './ui/changelog';
import { APP_VERSION } from './version';
import { TrainSim } from './sim/sim';
import { routeText } from './ui/preview-panel';

const app = new App();
(window as any).app = app; // handy for debugging in the console

const v2host = document.getElementById('view2d')!;
const v3host = document.getElementById('view3d')!;
const editor = new Editor2D(app, v2host);
const view3d = new View3D(app, v3host);
(window as any).view3d = view3d;
(window as any).editor = editor;
const sim = new TrainSim(app);
view3d.sim = sim;
view3d.vehicleTight = (p) => sim.vehicleTight(p);
editor.tightPoints = () => { const c = app.preview ? sim.clearance() : null; return c ? [...c.tight.loco, ...c.tight.car] : []; };

// readouts
const read2 = el('div', { class: 'readout' }, 'Move over the board');
v2host.appendChild(read2);
editor.onReadout = (s) => { read2.textContent = s; };
const read3 = el('div', { class: 'readout' }, view3d.toolHint());
v3host.appendChild(read3);
view3d.onReadout = (s) => { read3.textContent = s; };

// 3D toolbar
const tools: [Tool3D, string][] = [['orbit', 'Orbit'], ['distance', 'Distance'], ['angle', 'Angle'], ['bbox', 'Size'], ['gap', 'Gap']];
const tb3 = el('div', { class: 'toolbar' });
const secAxis = el('select', {}, el('option', { value: 'x' }, 'Section X'), el('option', { value: 'y' }, 'Section Y')) as HTMLSelectElement;
const secPos = el('input', { type: 'range', min: '0', max: '1000', value: '500', style: 'width:120px' }) as HTMLInputElement;
const secOn = el('input', { type: 'checkbox', title: 'Cross-section' }) as HTMLInputElement;
const applySection = () => {
  const { w, l } = app.boardSize();
  const ax = secAxis.value as 'x' | 'y';
  view3d.setSection(secOn.checked, ax, (parseFloat(secPos.value) / 1000) * (ax === 'x' ? w : l));
};
secAxis.onchange = applySection; secPos.oninput = applySection; secOn.onchange = applySection;
const seg = (...kids: (Node | null)[]) => el('div', { class: 'seg' }, ...kids);
/** Preview tab: train controls and view toggles, shown first in the 3D toolbar. */
const previewBar = (): Node[] => {
  const ps = app.project.preview;
  const sel = app.selection?.kind === 'piece' ? app.selection.id : null;
  const setView = (fn: (q: NonNullable<typeof ps>) => void) => app.edit(['sim'], (p) => { if (p.preview) fn(p.preview); }, false);
  const st = routeText(app, sim);
  return [
    seg(
      btn(sim.playing ? 'Pause' : 'Play', () => sim.setPlaying(!sim.playing), 'primary', 'Start or stop the train (Space)'),
      btn('Reverse', () => sim.reverse()),
      btn(sel ? 'Put on selected piece' : 'Put back on the track', () => sim.placeOn(sel), '', 'Select a piece in the 2D plan first to choose where the train starts'),
    ),
    seg(
      btn('See through terrain', () => setView((q) => { q.xray = !q.xray; }), ps?.xray ? 'active' : '', 'Show the train inside tunnels'),
      btn('Follow train', () => setView((q) => { q.chase = !q.chase; }), ps?.chase ? 'active' : '', 'Camera follows the locomotive'),
    ),
    el('div', { class: `seg preview-status ${st.level}`, role: 'status' }, st.text),
  ];
};
const renderTb3 = () => {
  if (view3d.previewMode) { tb3.replaceChildren(...previewBar()); return; }
  tb3.replaceChildren(
    seg(...tools.map(([t, l]) => btn(l, () => { view3d.tool = t; view3d.clearPicks(); read3.textContent = view3d.toolHint(); renderTb3(); }, view3d.tool === t ? 'active' : ''))),
    seg(
      btn('Pin measurement', () => { if (!view3d.pinMeasure()) read3.textContent = 'Measure a distance first.'; }),
      btn('Clearance check', () => { read3.textContent = 'Checking…'; setTimeout(() => { read3.textContent = view3d.clearanceCheck(); }, 10); }),
    ),
    seg(
      btn(view3d.showTiles ? 'Show terrain' : 'Show tiles', () => { view3d.showTiles = !view3d.showTiles; view3d.rebuildParts(); view3d.rebuildTerrain(); renderTb3(); }),
      btn(view3d.scaleUnits ? 'Units: scale' : 'Units: mm', () => { view3d.scaleUnits = !view3d.scaleUnits; view3d.rebuildOverlay(); renderTb3(); }),
    ),
    seg(el('label', { title: 'Cross-section' }, secOn, secAxis, secPos)),
    seg(el('label', {}, 'Explode',
      (() => { const r = el('input', { type: 'range', min: '0', max: '5', step: '0.5', value: String(view3d.explode), style: 'width:70px' }) as HTMLInputElement; r.oninput = () => { view3d.explode = parseFloat(r.value); view3d.rebuildParts(); }; return r; })())),
  );
};
renderTb3();
v3host.appendChild(tb3);

// 2D toolbar
const tb2 = el('div', { class: 'toolbar' });
const renderTb2 = () => tb2.replaceChildren(
  seg(
    btn('Select', () => { editor.setTool('select'); renderTb2(); }, editor.tool === 'select' ? 'active' : ''),
    btn('Measure', () => { editor.setTool('measure'); renderTb2(); }, editor.tool === 'measure' ? 'active' : ''),
    btn('Add tunnel', () => { editor.setTool('tunnel'); renderTb2(); }, editor.tool === 'tunnel' ? 'active' : '', 'Click on the track to drop a tunnel'),
    btn('Draw area', () => { editor.armArea(editor.areaKind); renderTb2(); }, editor.tool === 'area' ? 'active' : '', 'Mark out buildings, roads, foliage and more (pick the kind on the Scenery tab)'),
  ),
  seg(
    btn('Pin measurement', () => editor.pinMeasure()),
    btn('Fit view', () => { editor.fit(); editor.draw(); }),
    btn('Refresh preview', () => app.runPreview()),
  ),
);
renderTb2();
v2host.appendChild(tb2);
app.on((k) => { if (k.has('selection') || k.has('layout')) renderTb2(); });
app.on((k) => {
  if (!k.has('preview')) return;
  const ps = app.previewState;
  if (ps.error) app.setStatus(`Preview failed: ${ps.error}`);
  else if (app.preview && ps.ms !== undefined && !app.build) app.setStatus(`Fit preview updated in ${Math.round(ps.ms)} ms`);
});


// view switch
let mode: '2d' | '3d' = '2d';
const sw = document.getElementById('view-switch')!;
const setMode = (m: '2d' | '3d') => {
  mode = m;
  v2host.style.display = m === '2d' ? '' : 'none';
  v3host.style.display = m === '3d' ? '' : 'none';
  view3d.setVisible(m === '3d');
  if (m === '2d') editor.resize();
  sw.replaceChildren(btn('2D plan', () => setMode('2d'), m === '2d' ? 'active' : ''), btn('3D view', () => setMode('3d'), m === '3d' ? 'active' : ''));
};
setMode('2d');
app.on((k) => { if (k.has('build') && app.build && mode === '2d' && !app.buildState.running) { /* stay; user can switch */ } });

// panels
const panels = new Panels(app, editor, view3d, document.getElementById('tabs')!, document.getElementById('panel')!);
sim.onChange = () => { if (panels.tab === 'preview') panels.render(); renderTb3(); };
sim.onMove = () => {
  const s = tb3.querySelector<HTMLElement>('[role=status]');
  if (!s || !view3d.previewMode) return;
  const r = routeText(app, sim);
  s.textContent = r.text; s.className = `seg preview-status ${r.level}`;
};
panels.onTabShown = (t) => {
  const on = t === 'preview';
  if (on) setMode('3d');
  view3d.setPreview(on);
  renderTb3();
};
app.on((k) => { if (view3d.previewMode && (k.has('sim') || k.has('selection') || k.has('layout') || k.has('project'))) renderTb3(); });
window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement)?.tagName;
  if (e.code !== 'Space' || !view3d.previewMode || mode !== '3d' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
  e.preventDefault(); sim.setPlaying(!sim.playing);
});
view3d.setPreview(panels.tab === 'preview');
renderTb3();
if (panels.tab === 'preview') setMode('3d');

// sidebar: drag to resize, [ to collapse to an icon rail; picking a tab on the rail opens it
const layout = new SidebarLayout();
panels.onTabPicked = () => { if (layout.collapsed) layout.setCollapsed(false); };
const tourBtn = document.getElementById('tour-btn')!;
tourBtn.prepend(icon('compass', 16));
tourBtn.onclick = () => panels.startTour();

// top bar
document.querySelector('.brand-mark')!.append(icon('loco', 20));
document.querySelector('.brand-name')!.append(el('button', { class: 'version-chip', type: 'button', title: "What's new", onclick: () => openChangelog() }, `v${APP_VERSION}`));
const iconBtn = (ic: 'undo' | 'redo', label: string, key: string, fn: () => void) =>
  el('button', { class: 'icon-only', onclick: fn, title: `${label} (${key})`, 'aria-label': label }, icon(ic, 18));
document.getElementById('project-actions')!.append(
  el('div', { class: 'seg' }, iconBtn('undo', 'Undo', 'Ctrl+Z', () => app.undo()), iconBtn('redo', 'Redo', 'Ctrl+Y', () => app.redo())),
  el('button', { class: 'primary save', onclick: () => download(`${app.project.name.replace(/[^\w.-]+/g, '_')}.landscape`, app.saveFile()) }, icon('save', 16), 'Save'),
);
document.getElementById('theme-slot')!.append(themePicker());
const brandSub = document.getElementById('brand-sub')!;
app.on((k) => { if (k.has('project')) brandSub.textContent = `${app.project.name} · ${app.project.scale} scale`; });

// status pill: dot shows idle / working / error
const statusEl = document.getElementById('status')!;
new MutationObserver(() => {
  const t = statusEl.textContent ?? '';
  statusEl.classList.toggle('busy', /…|\.\.\.$/.test(t) || app.buildState.running);
  statusEl.classList.toggle('error', /fail|error|could not/i.test(t));
  statusEl.title = t;
}).observe(statusEl, { childList: true, characterData: true, subtree: true });
window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) app.redo(); else app.undo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); app.redo(); }
});

// boot
(async () => {
  app.setStatus('Loading geometry engine…');
  try { app.wasm = await getManifold(); } catch (e) { app.setStatus(`Geometry engine failed to load: ${(e as Error).message}`); }
  const saved = await loadAutosave();
  if (saved) { app.replaceProject(saved.project, saved.assets, saved.snapshots); app.setStatus('Restored your autosaved project'); }
  else { app.changed(['board', 'project']); app.setStatus('Ready'); }
  panels.render();
})();
