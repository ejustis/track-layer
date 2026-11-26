import './ui/style.css';
import { App } from './ui/state';
import { Editor2D } from './ui/editor2d';
import { View3D, Tool3D } from './ui/view3d';
import { Panels } from './ui/panels';
import { el, btn, download } from './ui/forms';
import { getManifold } from './geometry/manifold';
import { loadAutosave } from './project/store';

const app = new App();
(window as any).app = app; // handy for debugging in the console

const v2host = document.getElementById('view2d')!;
const v3host = document.getElementById('view3d')!;
const editor = new Editor2D(app, v2host);
const view3d = new View3D(app, v3host);
(window as any).view3d = view3d;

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
const renderTb3 = () => {
  tb3.replaceChildren(
    ...tools.map(([t, l]) => btn(l, () => { view3d.tool = t; view3d.clearPicks(); read3.textContent = view3d.toolHint(); renderTb3(); }, view3d.tool === t ? 'active' : '')),
    btn('Pin measurement', () => { if (!view3d.pinMeasure()) read3.textContent = 'Measure a distance first.'; }),
    btn('Clearance check', () => { read3.textContent = 'Checking…'; setTimeout(() => { read3.textContent = view3d.clearanceCheck(); }, 10); }),
    btn(view3d.showTiles ? 'Show terrain' : 'Show tiles', () => { view3d.showTiles = !view3d.showTiles; view3d.rebuildParts(); view3d.rebuildTerrain(); renderTb3(); }),
    btn(view3d.scaleUnits ? 'Units: scale' : 'Units: mm', () => { view3d.scaleUnits = !view3d.scaleUnits; view3d.rebuildOverlay(); renderTb3(); }),
    el('label', { style: 'display:flex;align-items:center;gap:4px;background:var(--panel);padding:2px 6px;border-radius:6px;border:1px solid var(--line)' }, secOn, secAxis, secPos),
    el('label', { style: 'display:flex;align-items:center;gap:4px;background:var(--panel);padding:2px 6px;border-radius:6px;border:1px solid var(--line)' }, 'Explode',
      (() => { const r = el('input', { type: 'range', min: '0', max: '5', step: '0.5', value: String(view3d.explode), style: 'width:70px' }) as HTMLInputElement; r.oninput = () => { view3d.explode = parseFloat(r.value); view3d.rebuildParts(); }; return r; })()),
  );
};
renderTb3();
v3host.appendChild(tb3);

// 2D toolbar
const tb2 = el('div', { class: 'toolbar' });
const renderTb2 = () => tb2.replaceChildren(
  btn('Select', () => { editor.setTool('select'); renderTb2(); }, editor.tool === 'select' ? 'active' : ''),
  btn('Measure', () => { editor.setTool('measure'); renderTb2(); }, editor.tool === 'measure' ? 'active' : ''),
  btn('Pin measurement', () => editor.pinMeasure()),
  btn('Add tunnel', () => { editor.setTool('tunnel'); renderTb2(); }, editor.tool === 'tunnel' ? 'active' : '', 'Click on the track to drop a tunnel'),
  btn('Fit view', () => { editor.fit(); editor.draw(); }),
  btn('Refresh preview', () => app.runPreview()),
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
  sw.replaceChildren(btn('2D plan', () => setMode('2d'), m === '2d' ? 'primary' : ''), btn('3D view', () => setMode('3d'), m === '3d' ? 'primary' : ''));
};
setMode('2d');
app.on((k) => { if (k.has('build') && app.build && mode === '2d' && !app.buildState.running) { /* stay; user can switch */ } });

// panels
const panels = new Panels(app, editor, view3d, document.getElementById('tabs')!, document.getElementById('panel')!);

// top bar
document.getElementById('project-actions')!.append(
  btn('Undo', () => app.undo(), '', 'Ctrl+Z'),
  btn('Redo', () => app.redo(), '', 'Ctrl+Y'),
  btn('Save', () => download(`${app.project.name.replace(/[^\w.-]+/g, '_')}.landscape`, app.saveFile())),
);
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
  if (saved) { app.replaceProject(saved.project, saved.assets); app.setStatus('Restored your autosaved project'); }
  else { app.changed(['board', 'project']); app.setStatus('Ready'); }
  panels.render();
})();
