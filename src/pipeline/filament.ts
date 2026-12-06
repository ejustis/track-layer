import type { PrintSettings } from '../project/types';

/**
 * Filament estimates and nozzle-based recommendations.
 *
 * The estimate works from each part's solid volume and surface area. A slicer prints a skin of
 * perimeters and top/bottom layers over every surface and fills the rest at the infill density; the
 * thin walls, roofs and ribs of a hollow tile are all skin. So the plastic is the skin (the surface
 * area times the skin thickness, never more than the part's volume) plus the infill share of what is
 * left inside the thick parts.
 */

export type Material = 'PLA' | 'PLA+' | 'PETG' | 'ABS' | 'ASA' | 'TPU';

export interface FilamentSettings {
  material: Material;
  /** filament diameter (mm): 1.75 or 2.85 */
  diameter: number;
  /** slicer infill (%) inside the thick, solid parts */
  infill: number;
  /** price per kg (0: no cost shown) */
  pricePerKg: number;
  /** average extrusion rate over a whole print (mm³/s), for the time estimate; 0 = from the nozzle */
  flow: number;
}

export const DENSITY: Record<Material, number> = { PLA: 1.24, 'PLA+': 1.24, PETG: 1.27, ABS: 1.04, ASA: 1.07, TPU: 1.21 };

export const NOZZLES = [0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1.0];

export const defaultFilament = (): FilamentSettings => ({ material: 'PLA+', diameter: 1.75, infill: 15, pricePerKg: 0, flow: 0 });

const r2 = (v: number, step: number) => Math.round(v / step) * step;

/** What a slicer should use with this nozzle, and the app's print settings that match it. */
export interface Recommendation {
  nozzle: number;
  lineWidth: number;
  layer: number;
  layerRange: [number, number];
  /** perimeters in the slicer (and lines across the app's walls) */
  wallLines: number;
  topBottomLayers: number;
  /** the skin a slicer lays over every surface (mm), for the estimate */
  skin: number;
  /** a typical hotend's melt limit with this nozzle (mm³/s), as the slicer's max volumetric speed */
  maxFlow: number;
  /** average extrusion over a whole print, travel and slow-downs included (mm³/s) */
  avgFlow: number;
  /** the app's print settings for this nozzle */
  print: Pick<PrintSettings, 'wall' | 'ribThickness' | 'ribSpacing' | 'meshTolerance' | 'minFloor' | 'tolerance'>;
}

export function recommend(nozzle: number): Recommendation {
  const n = NOZZLES.includes(nozzle) ? nozzle : Math.max(0.1, nozzle);
  const lineWidth = +r2(n * 1.125, 0.005).toFixed(3);
  const layer = +r2(n * 0.5, 0.02).toFixed(2);
  const layerRange: [number, number] = [+r2(n * 0.25, 0.02).toFixed(2), +r2(n * 0.75, 0.02).toFixed(2)];
  // walls at least 1.2 mm thick and at least two lines, and a whole number of lines (so the slicer
  // lays them as clean perimeters, with no slow gap fill between)
  const wallLines = Math.max(2, Math.ceil(1.2 / lineWidth - 1e-9));
  const topBottomLayers = Math.max(3, Math.ceil(1 / layer));
  const skin = Math.max(wallLines * lineWidth, topBottomLayers * layer);
  // a standard hotend melts about this much PLA a second through each nozzle
  const maxFlow = n <= 0.25 ? 4 : n <= 0.3 ? 7 : n <= 0.4 ? 12 : n <= 0.5 ? 14 : n <= 0.6 ? 16 : n <= 0.8 ? 20 : 24;
  return {
    nozzle: n, lineWidth, layer, layerRange, wallLines, topBottomLayers, skin, maxFlow, avgFlow: maxFlow * 0.45,
    print: {
      wall: +(wallLines * lineWidth).toFixed(2),
      // ribs: two lines (a single line is weak, and some slicers drop it)
      ribThickness: +(2 * lineWidth).toFixed(2),
      // the roof bridges between ribs; thicker layers bridge further
      ribSpacing: n < 0.4 ? 25 : n < 0.5 ? 30 : 35,
      // keep the simplified terrain within half a layer of the full-detail surface
      meshTolerance: +Math.min(0.3, r2(layer / 2, 0.05)).toFixed(2),
      // at least four layers
      minFloor: Math.max(2, +(Math.ceil(4 * layer * 10) / 10).toFixed(1)),
      // bigger nozzles round corners more: a little more play where parts fit together
      tolerance: n <= 0.4 ? 0.3 : n <= 0.6 ? 0.35 : n <= 0.8 ? 0.4 : 0.5,
    },
  };
}

/** A printed part, as far as the estimate needs it. */
export interface PartAmount { name: string; qty: number; volume: number; area: number }

export interface Estimate {
  parts: { name: string; qty: number; grams: number; hours: number }[];
  /** plastic, all parts and copies (mm³) */
  volume: number;
  grams: number;
  metres: number;
  hours: number;
  cost: number;
}

/** Plastic one copy of a part takes (mm³): its skin, plus the infill share of the inside. */
export function printedVolume(p: { volume: number; area: number }, skin: number, infill: number): number {
  const v = Math.max(0, p.volume), shell = Math.min(v, Math.max(0, p.area) * skin);
  return shell + (v - shell) * Math.min(1, Math.max(0, infill / 100));
}

export function estimate(parts: PartAmount[], nozzle: number, f: FilamentSettings): Estimate {
  const rec = recommend(nozzle);
  const flow = f.flow > 0 ? f.flow : rec.avgFlow;
  const rho = DENSITY[f.material] ?? 1.24;
  const out: Estimate = { parts: [], volume: 0, grams: 0, metres: 0, hours: 0, cost: 0 };
  for (const p of parts) {
    const v = printedVolume(p, rec.skin, f.infill);
    out.parts.push({ name: p.name, qty: p.qty, grams: (v * rho) / 1000, hours: v / flow / 3600 });
    out.volume += v * Math.max(0, p.qty);
  }
  out.grams = (out.volume * rho) / 1000;
  out.metres = out.volume / (Math.PI * (f.diameter / 2) ** 2) / 1000;
  out.hours = out.volume / flow / 3600;
  out.cost = (out.grams / 1000) * Math.max(0, f.pricePerKg);
  return out;
}

/** "3 h 20 min", "45 min", "2 d 5 h" */
export function formatHours(h: number): string {
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) { const H = Math.floor(h), M = Math.round((h - H) * 60); return M ? `${H} h ${M} min` : `${H} h`; }
  const D = Math.floor(h / 24), H = Math.round(h - D * 24);
  return H ? `${D} d ${H} h` : `${D} d`;
}

/** "850 g", "12.8 kg" */
export function formatGrams(g: number): string {
  return g < 1000 ? `${Math.round(g)} g` : `${(g / 1000).toFixed(g < 10000 ? 2 : 1)} kg`;
}
