import nData from '../../data/catalog-n.json';
import hoData from '../../data/catalog-ho.json';

export type Scale = 'N' | 'HO';

export interface StraightDef { kind: 'straight'; length: number; feeder?: boolean; bumper?: boolean; verified?: boolean }
export interface CurveDef { kind: 'curve'; radius: number; angle: number; feeder?: boolean; verified?: boolean }
export interface TurnoutDef {
  kind: 'turnout'; hand: 'L' | 'R'; length: number; divRadius: number; divAngle: number;
  motorSide: 'L' | 'R'; verified?: boolean;
}
export interface CrossingDef { kind: 'crossing'; length: number; angle: number; verified?: boolean }
export type PieceDef = StraightDef | CurveDef | TurnoutDef | CrossingDef;

export interface PartDef { name: string; contents: { piece: string; qty: number }[]; verified?: boolean }

export interface ScaleConstants {
  roadbedWidth: number;
  roadbedHeight: number;
  railTopAboveRoadbedBottom: number;
  trackSpacing: number;
  railJoinerTolerance: number;
  clearance: { width: number; height: number; verified?: boolean };
}

export interface Catalog {
  scale: Scale;
  ratio: number;
  notes?: string;
  constants: ScaleConstants;
  pieces: Record<string, PieceDef>;
  parts: Record<string, PartDef>;
}

const catalogs: Record<Scale, Catalog> = {
  N: nData as unknown as Catalog,
  HO: hoData as unknown as Catalog,
};

export function getCatalog(scale: Scale): Catalog {
  return catalogs[scale];
}

/** Check a catalog for internal consistency; returns a list of problems. */
export function validateCatalog(cat: Catalog): string[] {
  const errs: string[] = [];
  for (const [pn, part] of Object.entries(cat.parts)) {
    if (!part.contents?.length) errs.push(`${pn}: no contents`);
    for (const c of part.contents) {
      if (!cat.pieces[c.piece]) errs.push(`${pn}: unknown piece ${c.piece}`);
      if (!(c.qty > 0)) errs.push(`${pn}: bad qty`);
    }
  }
  for (const [id, p] of Object.entries(cat.pieces)) {
    if (p.kind === 'straight' && !(p.length > 0)) errs.push(`${id}: bad length`);
    if (p.kind === 'curve' && !(p.radius > 0 && p.angle > 0 && p.angle <= 90)) errs.push(`${id}: bad curve`);
    if (p.kind === 'turnout' && !(p.length > 0 && p.divRadius > 0 && p.divAngle > 0)) errs.push(`${id}: bad turnout`);
  }
  return errs;
}

export type Inventory = Record<string, number>; // part number -> packs owned

/** Expand an inventory of part numbers into individual piece counts. */
export function piecesOwned(cat: Catalog, inv: Inventory): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [pn, packs] of Object.entries(inv)) {
    const part = cat.parts[pn];
    if (!part || !(packs > 0)) continue;
    for (const c of part.contents) out[c.piece] = (out[c.piece] ?? 0) + c.qty * packs;
  }
  return out;
}

/** Which part numbers contain a given piece (used for shortfall reports). */
export function partsForPiece(cat: Catalog, piece: string): string[] {
  return Object.entries(cat.parts).filter(([, p]) => p.contents.some((c) => c.piece === piece)).map(([pn]) => pn);
}

/** Parse "20-000 x2, 20-100 x1" or one part per line ("20-000 2"). Unknown parts are reported. */
export function parseInventory(cat: Catalog, text: string): { inventory: Inventory; unknown: string[] } {
  const inventory: Inventory = {};
  const unknown: string[] = [];
  for (const raw of text.split(/[\n,;]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^([0-9]+-[0-9]+)\s*(?:[x×*:]\s*|\s+)?(\d+)?\s*$/i);
    if (!m) { unknown.push(line); continue; }
    const pn = m[1], qty = m[2] ? parseInt(m[2], 10) : 1;
    if (!cat.parts[pn]) { unknown.push(pn); continue; }
    inventory[pn] = (inventory[pn] ?? 0) + qty;
  }
  return { inventory, unknown };
}
