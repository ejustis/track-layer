import { el } from './forms';

/**
 * Dialogs drawn in the page, in place of the browser's confirm(), prompt() and alert(). Some
 * browsers and embedded views block those native dialogs (confirm() then answers "no" and the
 * action silently does nothing), and these match the app's look. Enter accepts, Esc or a click
 * outside cancels.
 */
function open<T>(build: (close: (v: T) => void) => { body: Node[]; focus: HTMLElement; accept: () => void }, cancelValue: T): Promise<T> {
  return new Promise((resolve) => {
    const prev = document.activeElement as HTMLElement | null;
    let done = false;
    const close = (v: T) => {
      if (done) return;
      done = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      prev?.focus?.();
      resolve(v);
    };
    const { body, focus, accept } = build(close);
    const box = el('div', { class: 'app-dialog', role: 'dialog', 'aria-modal': 'true' }, ...body);
    const overlay = el('div', { class: 'app-dialog-backdrop', onclick: (e: MouseEvent) => { if (e.target === overlay) close(cancelValue); } }, box);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(cancelValue); }
      else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); e.stopPropagation(); accept(); }
    };
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    focus.focus();
  });
}

/** Ask a yes/no question. `danger` styles the accept button for actions that throw work away. */
export function askConfirm(message: string, o: { ok?: string; cancel?: string; danger?: boolean } = {}): Promise<boolean> {
  return open<boolean>((close) => {
    const ok = el('button', { class: o.danger ? 'danger' : 'primary', onclick: () => close(true) }, o.ok ?? 'OK');
    return {
      body: [el('p', {}, message), el('div', { class: 'btns' }, ok, el('button', { onclick: () => close(false) }, o.cancel ?? 'Cancel'))],
      focus: ok,
      accept: () => close(true),
    };
  }, false);
}

/** Ask for a line of text; null when cancelled. */
export function askText(message: string, value = '', o: { ok?: string } = {}): Promise<string | null> {
  return open<string | null>((close) => {
    const input = el('input', { type: 'text', value, 'aria-label': message }) as HTMLInputElement;
    queueMicrotask(() => input.select());
    return {
      body: [el('label', {}, message), input, el('div', { class: 'btns' }, el('button', { class: 'primary', onclick: () => close(input.value) }, o.ok ?? 'OK'), el('button', { onclick: () => close(null) }, 'Cancel'))],
      focus: input,
      accept: () => close(input.value),
    };
  }, null);
}

/** Show a message (an error, say) until it's dismissed. */
export function showMessage(message: string, title?: string): Promise<void> {
  return open<void>((close) => {
    const ok = el('button', { class: 'primary', onclick: () => close() }, 'OK');
    return { body: [title ? el('h3', {}, title) : null, el('p', {}, message), el('div', { class: 'btns' }, ok)].filter(Boolean) as Node[], focus: ok, accept: () => close() };
  }, undefined);
}
