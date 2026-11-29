// Small inline stroke icons (24×24 viewBox, currentColor) so the UI needs no icon font or network.

const PATHS: Record<string, string> = {
  project: '<path d="M3 7h6l2 2h10v10H3z"/>',
  board: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="7" cy="9" r="1"/><circle cx="17" cy="15" r="1"/>',
  terrain: '<path d="M2 19l7-11 4 6 3-4 6 9z"/>',
  track: '<path d="M8 3c-3 6-3 12 0 18M16 3c3 6 3 12 0 18M6 7h12M5 12h14M6 17h12"/>',
  scenery: '<path d="M12 3l4 6h-2l3 5h-3l3 5H7l3-5H7l3-5H8z"/><path d="M12 19v2"/>',
  preview: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5z"/>',
  fit: '<path d="M3 20v-9a9 9 0 0 1 18 0v9"/><path d="M8 20v-6a4 4 0 0 1 8 0v6"/>',
  models: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>',
  print: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  export: '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 21h16"/>',
  save: '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 21h16"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
  loco: '<path d="M3 16h14l3-4V8h-6V5H6v3H3z"/><circle cx="7" cy="18.5" r="1.8"/><circle cx="15" cy="18.5" r="1.8"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>',
  build: '<path d="M4 20h16"/><path d="M6 20v-6h5v6M13 20V9h5v11"/><path d="M8.5 14V8l2-3"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chevronLeft: '<path d="M15 6l-6 6 6 6"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
};

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, size = 18): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="icon">${PATHS[name]}</svg>`;
  return t.content.firstElementChild as SVGSVGElement;
}
