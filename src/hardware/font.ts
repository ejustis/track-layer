import type { Vec2 } from '../core';

// 5x7 bitmap font for tile labels; each glyph is 7 rows of 5 bits.
const G: Record<string, number[]> = {
  '0': [14, 17, 19, 21, 25, 17, 14], '1': [4, 12, 4, 4, 4, 4, 14], '2': [14, 17, 1, 2, 4, 8, 31], '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2], '5': [31, 16, 30, 1, 1, 17, 14], '6': [6, 8, 16, 30, 17, 17, 14], '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14], '9': [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [28, 18, 17, 17, 17, 18, 28],
  E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31], '-': [0, 0, 0, 31, 0, 0, 0], ' ': [0, 0, 0, 0, 0, 0, 0],
};

/** Rectangles (as polygons) spelling `text`, pixel size px, origin at the lower-left. */
export function textPolys(text: string, px: number, mirrorX = false): Vec2[][] {
  const out: Vec2[][] = [];
  const chars = text.toUpperCase().split('');
  const width = chars.length * 6 * px - px;
  chars.forEach((ch, ci) => {
    const g = G[ch] ?? G[' '];
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) {
      if (!(g[r] & (1 << (4 - c)))) continue;
      let x = (ci * 6 + c) * px;
      const y = (6 - r) * px;
      if (mirrorX) x = width - x - px;
      // slightly overlapping pixels so neighbouring pixels union cleanly
      out.push([[x, y], [x + px * 1.02, y], [x + px * 1.02, y + px * 1.02], [x, y + px * 1.02]]);
    }
  });
  return out;
}

export function textWidth(text: string, px: number): number {
  return text.length * 6 * px - px;
}

/** North arrow pointing +y, centred at the origin. */
export function northArrow(size: number): Vec2[][] {
  const s = size;
  return [
    [[0, s / 2], [-s * 0.35, 0], [-s * 0.12, 0], [-s * 0.12, -s / 2], [s * 0.12, -s / 2], [s * 0.12, 0], [s * 0.35, 0]],
  ];
}
