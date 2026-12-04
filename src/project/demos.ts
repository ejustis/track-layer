import type { Project } from './types';
import { defaultProject } from './defaults';
import { getCatalog, Scale } from '../catalog/catalog';
import { buildChain, Move } from '../track/solver';
import { newArea, Area, AreaKind, primitiveOutline } from '../scenery/areas';
import { desertNoise } from '../terrain/noise';
import { updateRoutes } from '../scenery/switchbacks';
import { updateStraights } from '../scenery/flatten';
import { straightSettings } from '../terrain/fit';
import { projectBoard, projectTerrain } from './derive';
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
  // the south crossing on a timber trestle, the north one a truss; Mill lane's road bridge is a plate
  // girder. (Everything downstream of a crossing runs under its deck, so a deep girder or a big
  // clearance there would sink the river's whole lower course.)
  p.fit.bridgeStyle = 'truss';
  p.fit.bridgeClearance = 5;
  p.bridges = [{ id: 'demo-trestle', x: 640, y: 101, rot: 0, length: 130, width: 50, style: 'trestle' }];
  const r = 160;
  p.areas = [
    area('river', 'Mill river', [[700, 692], [640, 560], [560, 400], [600, 250], [660, 130], [610, 8]], r, { width: 34 }),
    area('foliage', 'Riverside wood', [[690, 470], [760, 420], [790, 300], [730, 220], [670, 290], [640, 390]], r),
    area('trail', 'Woodland path', [[500, 350], [640, 330], [700, 360], [760, 340], [830, 380], [900, 400]], r, {}),
    area('foliage', 'North wood', [[300, 520], [380, 560], [440, 540], [420, 490], [340, 480]], r),
    area('road', 'Valley lane', [[8, 300], [200, 280], [420, 200], [470, 40]], r, { lanes: 1, width: 25 }),
    area('road', 'Mill lane', [[285, 325], [470, 300], [660, 262]], r, { lanes: 1, width: 25, bridgeStyle: 'girder' }),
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
  // a gorge under the viaduct's arches: as deep as the track's height allows over the printed floor
  p.fit.bridgeClearance = 12;
  const r = 160;
  p.areas = [
    area('river', 'Gorge stream', [[540, 630], [500, 580], [470, 470], [480, 400]], r, { width: 22 }),
    area('river', 'Mountain beck', [[760, 480], [690, 445], [625, 405], [560, 380]], r, { width: 18, fallGrade: 15 }),
    area('water', 'Tarn', [[400, 400], [470, 440], [560, 410], [570, 330], [490, 280], [410, 320]], r),
    area('foliage', 'Pine forest', [[180, 380], [300, 450], [360, 360], [300, 230], [200, 250]], r),
    area('building', 'Station', box(540, 130, 80, 28, 0), r),
    area('road', 'Station road', [[540, 160], [600, 250], [700, 300]], r, { lanes: 1, width: 25 }),
    area('trail', 'Gorge walk', [[300, 470], [380, 520], [470, 520], [560, 470], [620, 430]], r, { bridgeStyle: 'truss' }),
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

/** An ellipse outline, for drawing buttes and mesas to size. */
function ellipseArea(kind: AreaKind, name: string, cx: number, cy: number, w: number, l: number, rot: number, ratio: number, extra: Partial<Area> = {}): Area {
  const prim = { type: 'ellipse' as const, cx, cy, w, l, rot };
  return { ...area(kind, name, primitiveOutline(prim), ratio, extra), curve: undefined, prim };
}

/**
 * N scale: a desert basin like northern Arizona's red-rock country. Mesas and buttes stand on a flat
 * floor cut by dry washes, below the rim of a plateau; a river drops off the rim over a waterfall and
 * crosses the line twice, and the track tunnels through a butte on its east curve.
 */
function arizona(): Project {
  const p = base('N', 'Demo: Painted Desert (Arizona)');
  p.board.spec = { width: 1500, length: 900, corners: [0, 1, 2, 3].map(() => ({ style: 'round' as const, radius: 40 })) };
  // the basin floor sits a little below the track, so there's room under the bridges for the river
  p.terrain = { source: 'generated', flatHeight: 14, noise: { ...desertNoise(23), baseHeight: 14 }, palette: 'desert' };
  p.fit.formationHeight = 20;
  p.fit.bridgeStyle = 'trestle';
  p.fit.bridgeClearance = 6; // room to see the trestle bents over the river
  p.inventory = { '20-000': 2, '20-110': 2 };
  p.layout = oval('N', { x: 378, y: 130, h: 0 }, 'S248', 3, 'R282-45', 4);
  p.bridges = [{ id: 'demo-truss', x: 637, y: 130, rot: 0, length: 130, width: 50, style: 'truss' }];
  const r = 160;
  p.areas = [
    // the rim of the plateau along the north edge, with pines on top
    area('plateau', 'Mogollon Rim', [[60, 780], [400, 770], [760, 790], [1100, 775], [1440, 785], [1440, 862], [60, 862]], r, { rough: 8 }),
    area('foliage', 'Ponderosa pines', [[1080, 815], [1300, 805], [1380, 860], [1120, 868]], r),
    // the river comes off the rim over a waterfall, winds between the buttes and leaves to the south
    area('river', 'Little Colorado', [[820, 875], [800, 790], [760, 690], [705, 560], [760, 420], [700, 280], [640, 140], [600, 12]], r, { width: 26 }),
    // monument valley: two mittens and a mesa on the basin floor, inside the loop
    ellipseArea('butte', 'West Mitten', 470, 520, 64, 52, 15, r),
    ellipseArea('butte', 'East Mitten', 585, 395, 58, 50, -20, r),
    area('mesa', 'Rain God Mesa', [[910, 350], [1060, 340], [1090, 420], [1040, 495], [925, 480]], r, { rough: 5 }),
    // a big butte on the east curve: the track tunnels through it
    ellipseArea('butte', 'Spider Rock', 1395, 412, 112, 124, 0, r, { height: 72 }),
    area('foliage', 'Juniper scrub', [[200, 250], [300, 238], [325, 320], [232, 342]], r),
    area('foliage', 'Mesquite', [[820, 560], [900, 545], [915, 610], [840, 625]], r),
    // Route 66 along the south edge, over the river on a road bridge, with a trading post
    area('road', 'Route 66', [[380, 52], [800, 48], [1200, 55], [1470, 50]], r, { lanes: 1, width: 25 }),
    area('building', 'Trading post', box(900, 88, 60, 26, 0), r),
    // a walking trail from the trading post across the line and up to the mesa's foot
    area('trail', 'Mesa trail', [[960, 66], [985, 180], [995, 255], [975, 300]], r, {}),
    // a walking trail up the rim to the pines, wound into switchbacks on the steep slope below the rim
    area('trail', 'Rim trail', [[1230, 722], [1235, 790], [1240, 845]], r, { curve: undefined, switchbacks: true }),
  ];
  // (the app re-winds it when it opens; worked out here too so the project is complete on its own)
  updateRoutes(p.areas, projectTerrain(p, new Map(), projectBoard(p), 2), r, 'demo', p.bridges);
  return p;
}

/** Roads and paths run straight over water (the app does this when it opens a project too; done here so the project is complete on its own). */
function straight(make: () => Project): () => Project {
  return () => { const p = make(), cat = getCatalog(p.scale); updateStraights(p.areas, cat.ratio, straightSettings(cat, p.fit), p.bridges); return p; };
}

export const DEMOS: Demo[] = [
  { id: 'river-valley', name: 'River valley', scale: 'N', blurb: 'An N-scale oval in rolling country. A river winds through the valley; the track crosses it on a timber trestle and a truss bridge, and a farm lane crosses it on a girder road bridge and a woodland path on a footbridge. The track climbs gently with the ground. There is a mill pond, woods, a farm and a level crossing.', make: straight(riverValley) },
  { id: 'mountain-viaduct', name: 'Mountain viaduct', scale: 'N', blurb: 'An N-scale mountain line: a tunnel through one end, a long stone viaduct of arches over a gorge stream, and a beck that tumbles over a waterfall into a tarn, and a walking path up the gorge.', make: straight(mountainViaduct) },
  { id: 'painted-desert', name: 'Painted Desert (Arizona)', scale: 'N', blurb: 'An N-scale oval in red-rock desert: a flat basin cut by dry washes under the rim of a plateau, with mesas and buttes like Monument Valley. The track tunnels through a butte, and a river drops off the rim over a waterfall and crosses the line on a timber trestle and a truss bridge. Route 66 runs past a trading post.', make: straight(arizona) },
  { id: 'riverside-town', name: 'Riverside town', scale: 'HO', blurb: 'A large HO oval beside a broad river (crossed twice on truss bridges), with a small town of streets, sidewalks and buildings inside the loop.', make: straight(riversideTown) },
];
