/**
 * Whether this is someone's first visit to the app (in this browser), so the guided tour opens by
 * itself then and never again, even for new projects. A visit is remembered in this browser; someone
 * who used the app before that was remembered is recognised by their autosaved work.
 */
const KEY = 'tlg.visited';
let first = false;

/** Call once at startup, before the first tab is shown. */
export function noteVisit(hasSavedWork: boolean): void {
  let seen: string | null = null;
  try { seen = localStorage.getItem(KEY); } catch { /* storage blocked: go by the saved work */ }
  first = !seen && !hasSavedWork;
  try { if (!seen) localStorage.setItem(KEY, new Date().toISOString()); } catch { /* storage blocked */ }
}

/** True during the visit in which the app was first opened in this browser. */
export const isFirstVisit = () => first;
