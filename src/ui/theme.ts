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
