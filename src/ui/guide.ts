import { el } from './forms';

export interface TourStep { target: string; title: string; body: string }

/** What each stage of the guided setup is for, shown in the tour. */
export const STAGE_INFO: Record<string, string> = {
  project: 'Name your layout and choose N or HO scale. Your work autosaves in this browser, and Save writes a .landscape file you can open later.',
  board: 'Set the size and corners of your mounting board, or upload its outline as STL, 3MF, SVG or DXF. Margins keep the track away from the edge.',
  terrain: 'Generate hills from a seed, load a heightmap or GeoTIFF, or start flat. Then shape it with the raise, lower, smooth and flatten brushes in the plan.',
  track: 'List the Kato Unitrack you own, then place pieces in the plan or let Auto layout find loops that fit. Checks flag overlaps and open ends.',
  scenery: 'Plan the whole map. Draw roads and hiking paths as curves (drag as you click to bend them), sketch ponds and woods freehand, mark out buildings and fields, and import STL, 3MF or OBJ models. Pick a kind for each; buildings, roads and water can level the ground under them.',
  fit: 'Set how the track bed sits in the ground, how steeply the track may climb with the ground (0–3 %, 1 % by default), and how bridges are built: girder, truss, trestle or viaduct. Drop tunnels and bridges on the track. The preview shows cuts, banks, tunnels and bridges as you go.',
  preview: 'Run a train round the layout in 3D. Throw the turnouts to see where it goes, and the tunnel check shows whether your train fits through every tunnel.',
  print: 'Finalize the print: enter your printer’s bed size, choose joints and fixings, print a test strip of two tiles, then build all the tiles. Build tiles in the top bar does the same from any tab.',
  export: 'Download every tile, the assembly map, the drilling template and the parts list as one zip.',
};

/**
 * A step-by-step coach mark: dims the page except one element (a spotlight drawn at body level, so
 * containers with overflow:hidden can't clip it) and shows a popover beside it with Back / Next / Skip.
 */
export class Tour {
  private spot = el('div', { class: 'tour-spot', 'aria-hidden': 'true' });
  private pop = el('div', { class: 'tour-pop', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'tour-title' });
  private steps: TourStep[] = [];
  private label = '';
  private i = 0;
  private raf = 0;
  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); this.close(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); this.go(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); this.go(-1); }
  };

  get open() { return this.raf !== 0; }

  start(label: string, steps: TourStep[]) {
    this.close();
    this.label = label; this.steps = steps; this.i = 0;
    document.body.append(this.spot, this.pop);
    window.addEventListener('keydown', this.onKey);
    this.render();
    // follow the target while the sidebar animates, scrolls or the window resizes
    const loop = () => { this.place(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }

  close() {
    if (!this.open) return;
    cancelAnimationFrame(this.raf); this.raf = 0;
    window.removeEventListener('keydown', this.onKey);
    this.spot.remove(); this.pop.remove();
  }

  private go(d: number) {
    const n = this.i + d;
    if (n < 0) return;
    if (n >= this.steps.length) { this.close(); return; }
    this.i = n; this.render();
  }

  private render() {
    const s = this.steps[this.i], last = this.i === this.steps.length - 1;
    const next = el('button', { class: 'primary', onclick: () => this.go(1) }, last ? 'Got it' : 'Next');
    this.pop.replaceChildren(
      el('div', { class: 'tour-head' }, el('span', { class: 'tour-eyebrow' }, `Guide · ${this.label}`), el('span', { class: 'muted' }, `${this.i + 1} of ${this.steps.length}`)),
      el('h2', { id: 'tour-title' }, s.title),
      el('p', {}, s.body),
      el('div', { class: 'tour-actions' },
        el('button', { class: 'tour-skip', onclick: () => this.close() }, 'Skip guide'),
        el('span', { style: 'flex:1' }),
        this.i > 0 ? el('button', { onclick: () => this.go(-1) }, 'Back') : null,
        next),
    );
    this.place();
    next.focus({ preventScroll: true });
  }

  private place() {
    const t = document.querySelector(this.steps[this.i]?.target ?? '') as HTMLElement | null;
    const r = t?.getBoundingClientRect();
    if (!r || !r.width || !r.height) { this.spot.style.display = 'none'; this.pop.style.left = '50%'; this.pop.style.top = '50%'; this.pop.style.transform = 'translate(-50%,-50%)'; this.pop.dataset.side = ''; return; }
    const vw = window.innerWidth, vh = window.innerHeight, pad = 4, gap = 14, m = 12;
    // clip the spotlight to the viewport so a tall panel doesn't push it off screen
    const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, vh);
    Object.assign(this.spot.style, { display: '', left: `${r.left - pad}px`, top: `${top - pad}px`, width: `${r.width + 2 * pad}px`, height: `${bottom - top + 2 * pad}px` });
    const pw = this.pop.offsetWidth, ph = this.pop.offsetHeight;
    let side: string, x: number, y: number;
    if (r.right + gap + pw + m <= vw) { side = 'right'; x = r.right + gap; y = top + Math.min(24, (bottom - top) / 2) - 24; }
    else if (r.bottom + gap + ph + m <= vh) { side = 'below'; x = r.left; y = r.bottom + gap; }
    else if (r.top - gap - ph - m >= 0) { side = 'above'; x = r.left; y = r.top - gap - ph; }
    else { side = ''; x = (vw - pw) / 2; y = vh - ph - m; }
    x = Math.max(m, Math.min(vw - pw - m, x)); y = Math.max(m, Math.min(vh - ph - m, y));
    Object.assign(this.pop.style, { left: `${x}px`, top: `${y}px`, transform: '' });
    this.pop.dataset.side = side;
    // point the arrow at the middle of the visible target
    const ay = side === 'right' ? Math.max(16, Math.min(ph - 16, (top + bottom) / 2 - y)) : 0;
    const ax = side === 'below' || side === 'above' ? Math.max(16, Math.min(pw - 16, r.left + r.width / 2 - x)) : 0;
    this.pop.style.setProperty('--ay', `${ay}px`); this.pop.style.setProperty('--ax', `${ax}px`);
  }
}
