import type { Project } from './types';
import { defaultProject } from './defaults';
import { getCatalog, Scale } from '../catalog/catalog';
import { buildChain, Move } from '../track/solver';
import { newArea, Area, AreaKind } from '../scenery/areas';
import type { Vec2, Pose } from '../core';

/**
 * Demo layouts: complete projects (board, terrain, track, scenery, tunnels and bridges) that show
 * what the app can make. They are built from code, so they always match the current catalog and
 * settings; loading one replaces the current project like "New project" does.
 */
export interface Demo {
  id: string;
  name: string;
  scale: Scale;
  blurb: string;
  make: () => Project;
}

/** An oval: `straights` straight pieces on each side and a 180° turn of `curve` pieces at each end. */
function oval(scale: Scale, start: Pose, straight: string, straights: number, curve: string, perTurn: number) {
  const s: Move = { piece: straight, mirror: false }, c: Move = { piece: curve, mirror: false };
  const half = [...Array(straights).fill(s), ...Array(perTurn).fill(c)];
  return { pieces: buildChain(getCatalog(scale), start, [...half, ...half]).pieces };
}

let n = 0;
function area(kind: AreaKind, name: string, pts: Vec2[], ratio: number, extra: Partial<Area> = {}): Area {
  const a = newArea(`demo-${kind}-${++n}`, kind, pts, ratio, 1);
  return { ...a, name, ...extra };
}

/** A rectangle centred on (x, y), turned `deg` degrees. */
function box(x: number, y: number, w: number, l: number, deg = 0): Vec2[] {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return ([[-w / 2, -l / 2], [w / 2, -l / 2], [w / 2, l / 2], [-w / 2, l / 2]] as Vec2[]).map(([u, v]) => [x + u * c - v * s, y + u * s + v * c]);
}

function base(scale: Scale, name: string): Project {
  const p = defaultProject(scale);
  p.name = name;
  p.guide = { tab: 'fit', seen: ['project', 'board', 'terrain', 'track', 'scenery', 'fit'], auto: false };
  return p;
}

/** N scale: an oval in a valley, with a river crossing both straights on bridges. */
function riverValley(): Project {
  const p = base('N', 'Demo: River valley');
  p.board.spec = { width: 1200, length: 700, corners: [0, 1, 2, 3].map(() => ({ style: 'round' as const, radius: 60 })) };
  p.terrain = { source: 'generated', flatHeight: 10, noise: { seed: 21, maxHeight: 38, baseHeight: 16, scale: 420, octaves: 5, roughness: 0.5, ridge: 0.2, mountainMask: 0.35 } };
  p.fit.formationHeight = 22;
  p.inventory = { '20-000': 1, '20-100': 2, '20-020': 1 };
  p.layout = oval('N', { x: 352, y: 101, h: 0 }, 'S248', 2, 'R249-45', 4);
  // the south crossing on a timber trestle; the north one and Mill lane's bridge are plate girders
  p.fit.bridgeStyle = 'girder';
  p.fit.bridgeClearance = 8; // room under the decks to see the trestle bents
  p.bridges = [{ id: 'demo-trestle', x: 640, y: 101, rot: 0, length: 130, width: 50, style: 'trestle' }];
  const r = 160;
  p.areas = [
    area('river', 'Mill river', [[700, 692], [640, 560], [560, 400], [600, 250], [660, 130], [610, 8]], r, { width: 34 }),
    area('foliage', 'Riverside wood', [[690, 470], [760, 420], [790, 300], [730, 220], [670, 290], [640, 390]], r),
    area('foliage', 'North wood', [[300, 520], [380, 560], [440, 540], [420, 490], [340, 480]], r),
    area('road', 'Valley lane', [[8, 300], [200, 280], [420, 200], [470, 40]], r, { lanes: 1, width: 25 }),
    area('road', 'Mill lane', [[285, 325], [470, 300], [660, 262]], r, { lanes: 1, width: 25 }),
    area('building', 'Farmhouse', box(250, 340, 45, 30, -8), r),
    area('building', 'Barn', box(330, 300, 55, 35, -14), r),
    area('field', 'Wheat field', [[800, 400], [920, 400], [920, 500], [800, 500]], r),
    area('water', 'Mill pond', [[380, 430], [450, 470], [500, 420], [470, 360], [400, 370]], r),
  ];
  return p;
}

/** N scale: a mountain line with a tunnel through one end and a long viaduct over a gorge. */
function mountainViaduct(): Project {
  const p = base('N', 'Demo: Mountain viaduct');
  p.terrain = { source: 'generated', flatHeight: 10, noise: { seed: 5, maxHeight: 75, baseHeight: 14, scale: 380, octaves: 6, roughness: 0.55, ridge: 0.45, mountainMask: 0.55 } };
  p.fit.formationHeight = 26;
  p.inventory = { '20-000': 1, '20-100': 2 };
  p.layout = oval('N', { x: 376, y: 76, h: 0 }, 'S248', 1, 'R249-45', 4);
  p.tunnels = [{ id: 'demo-tunnel', x: 873, y: 325, rot: 90, length: 260, width: 100 }];
  p.bridges = [{ id: 'demo-viaduct', x: 500, y: 574, rot: 180, length: 230, width: 56, style: 'viaduct' }];
  p.fit.bridgeClearance = 20; // a deep gorge under the viaduct's arches
  const r = 160;
  p.areas = [
    area('river', 'Gorge stream', [[540, 630], [500, 580], [470, 470], [480, 400]], r, { width: 22 }),
    area('river', 'Mountain beck', [[760, 480], [690, 445], [625, 405], [560, 380]], r, { width: 18, fallGrade: 15 }),
    area('water', 'Tarn', [[400, 400], [470, 440], [560, 410], [570, 330], [490, 280], [410, 320]], r),
    area('foliage', 'Pine forest', [[180, 380], [300, 450], [360, 360], [300, 230], [200, 250]], r),
    area('building', 'Station', box(540, 130, 80, 28, 0), r),
    area('road', 'Station road', [[540, 160], [600, 250], [700, 300]], r, { lanes: 1, width: 25 }),
  ];
  return p;
}

/** HO scale: a large oval beside a river, with a small town inside it. */
function riversideTown(): Project {
  const p = base('HO', 'Demo: Riverside town (HO)');
  p.board.spec = { width: 1800, length: 1300, corners: [] };
  p.terrain = { source: 'generated', flatHeight: 18, noise: { seed: 42, maxHeight: 60, baseHeight: 22, scale: 600, octaves: 5, roughness: 0.5, ridge: 0.15, mountainMask: 0.3 } };
  p.fit.formationHeight = 32;
  p.fit.bridgeStyle = 'truss';
  p.inventory = { '2-150': 1, '2-210': 4 };
  p.layout = oval('HO', { x: 654, y: 100, h: 0 }, 'S246', 2, 'R550-22.5', 8);
  const r = 87;
  p.areas = [
    area('river', 'Broad river', [[1690, 1262], [1450, 1000], [1250, 650], [1300, 300], [1185, 20]], r, { width: 70 }),
    area('road', 'High street', [[400, 650], [700, 640], [1000, 660]], r, { lanes: 2, sidewalks: 'both' }),
    area('road', 'Church lane', [[700, 640], [690, 860]], r, { lanes: 1, width: 46 }),
    area('building', 'Church', box(620, 820, 70, 110, 0), r),
    area('building', 'Shop row', box(560, 560, 200, 60, 0), r),
    area('building', 'Inn', box(880, 560, 110, 70, 0), r),
    area('building', 'Houses', box(860, 760, 120, 80, 0), r),
    area('foliage', 'Riverbank trees', [[1350, 900], [1480, 980], [1520, 860], [1420, 760]], r),
    area('field', 'Meadow', [[30, 30], [230, 30], [230, 180], [30, 180]], r),
  ];
  return p;
}

export const DEMOS: Demo[] = [
  { id: 'river-valley', name: 'River valley', scale: 'N', blurb: 'An N-scale oval in rolling country. A river winds through the valley; the track crosses it on a timber trestle and a girder bridge, and a farm lane crosses it on a road bridge. The track climbs gently with the ground. There is a mill pond, woods, a farm and a level crossing.', make: riverValley },
  { id: 'mountain-viaduct', name: 'Mountain viaduct', scale: 'N', blurb: 'An N-scale mountain line: a tunnel through one end, a long stone viaduct of arches over a gorge stream, and a beck that tumbles over a waterfall into a tarn.', make: mountainViaduct },
  { id: 'riverside-town', name: 'Riverside town', scale: 'HO', blurb: 'A large HO oval beside a broad river (crossed twice on truss bridges), with a small town of streets, sidewalks and buildings inside the loop.', make: riversideTown },
];
