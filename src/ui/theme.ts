import { el } from './forms';
import { icon, IconName } from './icons';

export type Theme = 'train' | 'light' | 'dark';
const KEY = 'tlg.theme';
const THEMES: [Theme, string, IconName][] = [['train', 'Train', 'loco'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']];

export function getTheme(): Theme {
  const t = document.documentElement.dataset.theme;
  return t === 'light' || t === 'dark' || t === 'train' ? t : 'train';
}

export function setTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(KEY, t); } catch { /* storage blocked: theme just isn't remembered */ }
  window.dispatchEvent(new CustomEvent('themechange', { detail: t }));
}

/** Read a CSS custom property from the root, with a fallback. */
export function cssVar(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

export function themePicker(): HTMLElement {
  const wrap = el('div', { class: 'seg', role: 'group', 'aria-label': 'Theme' });
  const render = () => wrap.replaceChildren(...THEMES.map(([t, label, ic]) => {
    const b = el('button', { 'aria-pressed': String(getTheme() === t), onclick: () => { setTheme(t); render(); }, title: `${label} theme` }, icon(ic, 15), label);
    return b;
  }));
  render();
  return wrap;
}

/**
 * Desert terrain colour (0–255 RGB) for a height share `v` (0 lowest, 1 highest) and a steepness
 * `steep` (0 flat, 1 a cliff): pale sand on the basin floors, warming to orange on the slopes and red
 * sandstone higher up, with cliffs a deeper red-brown.
 */
export function desertColour(v: number, steep: number, band = 0): [number, number, number] {
  const c = (a: number[], b: number[], t: number) => a.map((x, i) => x + (b[i] - x) * Math.max(0, Math.min(1, t)));
  const sand = [226, 200, 158], ochre = [214, 150, 92], red = [178, 88, 52], cliff = [140, 64, 40];
  let col = v < 0.35 ? c(sand, ochre, v / 0.35) : c(ochre, red, (v - 0.35) / 0.5);
  col = c(col, cliff, steep);
  // rock strata: a gentle light/dark banding on the slopes
  const shade = 1 + 0.07 * band * Math.min(1, steep * 2 + v);
  return [Math.min(255, col[0] * shade), Math.min(255, col[1] * shade), Math.min(255, col[2] * shade)].map(Math.round) as [number, number, number];
}
