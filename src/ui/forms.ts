export type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') e.className = v;
    else if (k === 'style') e.setAttribute('style', v);
    else if (k in e && typeof v !== 'string') (e as any)[k] = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

export const h3 = (t: string) => el('h3', {}, t);

export function hint(t: string) { return el('div', { class: 'hint' }, t); }

export function numRow(label: string, value: number, set: (v: number) => void, o: { min?: number; max?: number; step?: number; unit?: string; hint?: string } = {}) {
  const input = el('input', { type: 'number', value: String(+value.toFixed(4)), min: o.min, max: o.max, step: o.step ?? 'any' }) as HTMLInputElement;
  input.addEventListener('change', () => { const v = parseFloat(input.value); if (Number.isFinite(v)) set(v); });
  return el('div', { class: 'row' }, el('label', {}, label + (o.unit ? ` (${o.unit})` : '')), input, o.hint ? hint(o.hint) : null);
}

/** A number that may be left empty (undefined), e.g. "set it, or leave it to the drag". */
export function optNumRow(label: string, value: number | undefined, set: (v: number | undefined) => void, o: { unit?: string; hint?: string; placeholder?: string; min?: number } = {}) {
  const input = el('input', { type: 'number', step: 'any', min: o.min, placeholder: o.placeholder ?? 'any', value: value === undefined ? '' : String(+value.toFixed(2)) }) as HTMLInputElement;
  input.addEventListener('change', () => { const v = parseFloat(input.value); set(Number.isFinite(v) ? v : undefined); });
  return el('div', { class: 'row' }, el('label', {}, label + (o.unit ? ` (${o.unit})` : '')), input, o.hint ? hint(o.hint) : null);
}

export function textRow(label: string, value: string, set: (v: string) => void) {
  const input = el('input', { type: 'text', value }) as HTMLInputElement;
  input.addEventListener('change', () => set(input.value));
  return el('div', { class: 'row' }, el('label', {}, label), input);
}

export function selRow<T extends string>(label: string, value: T, options: [T, string][], set: (v: T) => void, h?: string) {
  const s = el('select', {}, ...options.map(([v, l]) => el('option', { value: v, selected: v === value }, l))) as HTMLSelectElement;
  s.addEventListener('change', () => set(s.value as T));
  return el('div', { class: 'row' }, el('label', {}, label), s, h ? hint(h) : null);
}

export function chkRow(label: string, value: boolean, set: (v: boolean) => void, h?: string) {
  const c = el('input', { type: 'checkbox', checked: value }) as HTMLInputElement;
  c.addEventListener('change', () => set(c.checked));
  return el('div', { class: 'row' }, el('label', {}, label), c, h ? hint(h) : null);
}

export function sliderRow(label: string, value: number, min: number, max: number, step: number, set: (v: number) => void) {
  const out = el('output', {}, String(value));
  const r = el('input', { type: 'range', min, max, step, value: String(value) }) as HTMLInputElement;
  r.addEventListener('input', () => { out.textContent = r.value; });
  r.addEventListener('change', () => set(parseFloat(r.value)));
  return el('div', { class: 'slider-row' }, el('label', {}, label), r, out);
}

export function btn(label: string, onClick: () => void, cls = '', title?: string) {
  return el('button', { class: cls, onclick: onClick, title }, label);
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((res) => {
    const i = el('input', { type: 'file', accept }) as HTMLInputElement;
    i.addEventListener('change', () => res(i.files?.[0] ?? null));
    i.click();
  });
}

export function download(name: string, data: Uint8Array | string, mime = 'application/octet-stream') {
  const blob = new Blob([typeof data === 'string' ? data : (data as BlobPart)], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
