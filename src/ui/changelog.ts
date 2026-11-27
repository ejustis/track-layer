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

/** Modal "What's new" dialog showing the changelog. */
export function openChangelog() {
  if (!dlg) {
    dlg = el('dialog', { class: 'modal', 'aria-labelledby': 'changelog-title' }) as HTMLDialogElement;
    dlg.append(
      el('div', { class: 'modal-head' },
        el('h2', { id: 'changelog-title' }, `What's new · v${APP_VERSION}`),
        el('button', { class: 'icon-only', 'aria-label': 'Close', onclick: () => dlg!.close() }, '✕')),
      el('div', { class: 'modal-body' }, renderChangelog()));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg!.close(); }); // backdrop click
    document.body.append(dlg);
  }
  dlg.showModal();
}
