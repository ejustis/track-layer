import type { Catalog } from '../src/catalog/catalog';
import { defaultFit, FitParams } from '../src/terrain/fit';

/** Fit settings with the track all at the formation height (no grade) and the plain girder style's depth left out of the way. */
export function flatFit(cat: Catalog): FitParams {
  return { ...defaultFit(cat), maxGrade: 0, bridgeStyle: 'truss' };
}
