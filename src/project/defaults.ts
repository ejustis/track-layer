import type { Project } from './types';
import type { Scale } from '../catalog/catalog';
import { getCatalog } from '../catalog/catalog';
import { defaultFit } from '../terrain/fit';
import { defaultNoise } from '../terrain/noise';
import { defaultPreview } from '../sim/train';
import { defaultFilament } from '../pipeline/filament';

/**
 * Starting values. These are educated guesses for a 0.4 mm nozzle; the plan says the real
 * defaults get tuned from test prints in phase 4.
 */
export function defaultProject(scale: Scale = 'N'): Project {
  const cat = getCatalog(scale);
  const ho = scale === 'HO';
  return {
    version: 2,
    name: 'Untitled landscape',
    scale,
    inventory: ho ? { '2-150': 2, '2-210': 4 } : { '20-000': 2, '20-020': 1, '20-100': 2, '20-021': 1 },
    board: {
      mode: 'parametric',
      spec: ho ? { width: 1800, length: 1300, corners: [] } : { width: 1000, length: 650, corners: [{ style: 'round', radius: 60 }, { style: 'round', radius: 60 }, { style: 'round', radius: 60 }, { style: 'round', radius: 60 }] },
      shrink: 0,
      trackMargin: ho ? 25 : 15,
    },
    terrain: { source: 'generated', flatHeight: 10, noise: { ...defaultNoise, maxHeight: ho ? 110 : 60, baseHeight: ho ? 18 : 12 } },
    layout: { pieces: [] },
    tunnels: [],
    bridges: [],
    areas: [],
    fit: defaultFit(cat),
    printer: { bedX: 256, bedY: 256, maxZ: 250, margin: 5, nozzle: 0.4 },
    filament: defaultFilament(),
    print: {
      minFloor: 2, wall: 1.6, tolerance: 0.3, hollow: true, ribSpacing: 25, ribThickness: 1.2,
      wireHole: 6, labels: true, portals: true, cell: ho ? 1.5 : 1, meshTolerance: 0.1,
    },
    joints: {
      style: 'none',
      pins: { diameter: 3, length: 16, spacing: 80, clearance: 0.2, printed: false },
      puzzle: { size: 14, perEdge: 2, clearance: 0.25 },
      magnets: { diameter: 6, thickness: 3, spacing: 90, clearance: 0.2, skin: 0.6 },
    },
    fixing: {
      style: 'glue',
      glue: { rimWidth: 5 },
      screws: { size: 'M3 × 16', pilot: 2.5, insert: false, insertDiameter: 4.2, insertDepth: 5.5, bossDepth: 8, spacing: 120, useBoardHoles: false },
      pins: { diameter: 3, depth: 6, clearance: 0.2, spacing: 140, useBoardHoles: false },
      templatePieces: false,
    },
    lids: { mode: 'removable', margin: 10, pinDiameter: 3, pinClearance: 0.2, notch: true },
    models: { library: [], placed: [] },
    measurements: [],
    exportFormat: '3mf',
    preview: defaultPreview(cat.ratio),
    guide: { tab: 'project', seen: [], auto: true },
  };
}
