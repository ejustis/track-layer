import changelog from '../../CHANGELOG.md?raw';
import { el } from './forms';
import { APP_VERSION } from '../version';

/** Inline markdown: **bold**, `code` and [text](url). Text is escaped by building DOM nodes. */
function inline(t: string): Node[] {
  const out: Node[] = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    if (m.index > last) out.push(document.createTextNode(t.slice(last, m.index)));
    if (m[1]) out.push(el('strong', {}, m[1]));
    else if (m[2]) out.push(el('code', {}, m[2]));
    else out.push(el('a', { href: m[4], target: '_blank', rel: 'noopener' }, m[3]));
    last = re.lastIndex;
  }
  if (last < t.length) out.push(document.createTextNode(t.slice(last)));
  return out;
}

/** Just enough markdown for CHANGELOG.md: headings, bullets and paragraphs. */
export function renderChangelog(md: string = changelog): HTMLElement {
  const root = el('div', { class: 'changelog' });
  let list: HTMLElement | null = null;
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd();
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) { if (!list) { list = el('ul'); root.append(list); } list.append(el('li', {}, ...inline(li[1]))); continue; }
    list = null;
    if (h) {
      if (h[1].length === 1) continue; // the document title is the dialog's title
      const text = h[2].replace(/^\[([^\]]+)\]/, 'v$1');
      root.append(el(h[1].length === 2 ? 'h3' : 'h4', {}, text));
    } else if (line.trim()) root.append(el('p', {}, ...inline(line)));
  }
  return root;
}

let dlg: HTMLDialogElement | null = null;
let note: HTMLElement | null = null;

/**
 * Modal "What's new" dialog showing the changelog. `since` adds a line saying the app was updated:
 * from that version, or (true) from an earlier one we don't know.
 */
export function openChangelog(since?: string | true) {
  if (!dlg) {
    dlg = el('dialog', { class: 'modal', 'aria-labelledby': 'changelog-title' }) as HTMLDialogElement;
    note = el('p', { class: 'changelog-note' });
    dlg.append(
      el('div', { class: 'modal-head' },
        el('h2', { id: 'changelog-title' }, `What's new · v${APP_VERSION}`),
        el('button', { class: 'icon-only', 'aria-label': 'Close', onclick: () => dlg!.close() }, '✕')),
      el('div', { class: 'modal-body' }, note, renderChangelog()));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg!.close(); }); // backdrop click
    document.body.append(dlg);
  }
  note!.textContent = since ? `The app has been updated since you last used it${since === true ? '' : ` (v${since})`}. Here's what's changed.` : '';
  note!.hidden = !since;
  dlg.showModal();
}

/** The version this browser last ran, kept so the changelog can open once after an update. */
const SEEN_KEY = 'tlg.lastVersion';

/** True when version `a` is newer than `b` (dotted numbers; anything unreadable counts as older). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map((x) => parseInt(x, 10)), pb = b.split('.').map((x) => parseInt(x, 10));
  if (pa.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = Number.isNaN(pb[i]) ? -1 : pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/**
 * Open the changelog the first time someone comes back after an update. The version they last ran
 * is remembered in this browser; someone who used the app before that was remembered (an older
 * version) is recognised by their autosaved work (`returning`). New visitors just get remembered.
 * Returns whether it opened.
 */
export function showChangelogAfterUpdate(returning: boolean): boolean {
  if (!/^\d+(\.\d+)*$/.test(APP_VERSION)) return false; // a development build
  let last: string | null = null;
  try { last = localStorage.getItem(SEEN_KEY); } catch { return false; } // storage blocked: don't nag every visit
  try { localStorage.setItem(SEEN_KEY, APP_VERSION); } catch { /* storage blocked */ }
  const updated = last ? isNewer(APP_VERSION, last) : returning;
  if (updated) openChangelog(last ?? true);
  return updated;
}
