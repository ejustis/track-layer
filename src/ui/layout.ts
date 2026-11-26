import { icon } from './icons';

const W_KEY = 'tlg.sidebarW', C_KEY = 'tlg.sidebarCollapsed';
const MIN = 280, MAX = 720, DEFAULT = 360;

const store = (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* not remembered */ } };

/** Resizable splitter and collapse-to-rail for the sidebar. Width and state are remembered per browser. */
export class SidebarLayout {
  private root = document.documentElement;
  private app = document.getElementById('app')!;
  private splitter = document.getElementById('splitter')!;
  private btn = document.getElementById('collapse') as HTMLButtonElement;

  constructor() {
    this.renderButton();
    this.btn.onclick = () => this.setCollapsed(!this.collapsed);
    this.splitter.addEventListener('pointerdown', (e) => this.startDrag(e));
    this.splitter.addEventListener('dblclick', () => this.setWidth(DEFAULT));
    this.splitter.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); this.setWidth(this.width + (e.key === 'ArrowLeft' ? -16 : 16)); }
      else if (e.key === 'Home') { e.preventDefault(); this.setWidth(MIN); }
      else if (e.key === 'End') { e.preventDefault(); this.setWidth(MAX); }
    });
    this.syncAria();
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '[' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); this.setCollapsed(!this.collapsed); }
    });
  }

  get collapsed() { return this.root.classList.contains('sidebar-collapsed'); }

  get width() {
    const v = parseFloat(getComputedStyle(this.root).getPropertyValue('--sidebar-w'));
    return Number.isFinite(v) ? v : DEFAULT;
  }

  private clamp(w: number) { return Math.round(Math.max(MIN, Math.min(MAX, window.innerWidth * 0.6, w))); }

  setWidth(w: number, persist = true) {
    w = this.clamp(w);
    this.root.style.setProperty('--sidebar-w', `${w}px`);
    if (persist) store(W_KEY, w === DEFAULT ? null : String(w));
    this.syncAria();
  }

  setCollapsed(c: boolean) {
    this.root.classList.toggle('sidebar-collapsed', c);
    store(C_KEY, c ? '1' : null);
    this.renderButton();
  }

  private renderButton() {
    const c = this.collapsed;
    this.btn.replaceChildren(icon(c ? 'chevronRight' : 'chevronLeft', 16));
    this.btn.title = `${c ? 'Expand' : 'Collapse'} sidebar ( [ )`;
    this.btn.setAttribute('aria-label', c ? 'Expand sidebar' : 'Collapse sidebar');
    this.btn.setAttribute('aria-expanded', String(!c));
  }

  private syncAria() {
    this.splitter.setAttribute('aria-valuemin', String(MIN));
    this.splitter.setAttribute('aria-valuemax', String(MAX));
    this.splitter.setAttribute('aria-valuenow', String(Math.round(this.width)));
  }

  private startDrag(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    this.splitter.setPointerCapture(e.pointerId);
    this.app.classList.add('dragging');
    const x0 = e.clientX, w0 = this.width;
    let raf = 0, next = w0;
    const move = (ev: PointerEvent) => {
      next = w0 + ev.clientX - x0;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; this.setWidth(next, false); });
    };
    const up = () => {
      this.splitter.removeEventListener('pointermove', move);
      this.splitter.removeEventListener('pointerup', up);
      this.splitter.removeEventListener('pointercancel', up);
      this.app.classList.remove('dragging');
      this.setWidth(next);
    };
    this.splitter.addEventListener('pointermove', move);
    this.splitter.addEventListener('pointerup', up);
    this.splitter.addEventListener('pointercancel', up);
  }
}
