/**
 * Pixel grid for the Exec wordmark, traced from the canonical wordmark PNG
 * (`components/ExecWordmark.tsx`). Each glyph is 12 units wide on a 13-row
 * grid; glyphs sit 2 units apart. `#` is an inked cell.
 */
const E = [
  '..########..',
  '..########..',
  '############',
  '###......###',
  '###......###',
  '############',
  '############',
  '############',
  '###.........',
  '###.........',
  '############',
  '..##########',
  '..##########',
];

const X = [
  '###......###',
  '###......###',
  '#####..#####',
  '..###..###..',
  '..###..###..',
  '..########..',
  '....####....',
  '..########..',
  '..###..###..',
  '..###..###..',
  '#####..#####',
  '###......###',
  '###......###',
];

const C = [
  '..########..',
  '..########..',
  '############',
  '###......###',
  '###......###',
  '###......###',
  '###.........',
  '###......###',
  '###......###',
  '###......###',
  '############',
  '..########..',
  '..########..',
];

export const GLYPH_WIDTH = 12;
export const GLYPH_GAP = 2;
export const WORDMARK_ROWS = 13;
export const WORDMARK_GLYPHS = [E, X, E, C] as const;
export const WORDMARK_COLUMNS = WORDMARK_GLYPHS.length * GLYPH_WIDTH + (WORDMARK_GLYPHS.length - 1) * GLYPH_GAP;

export interface WordmarkCell {
  x: number;
  y: number;
  /** Index of the glyph this cell belongs to (0-3). */
  letter: number;
  /** Small deterministic 0-6 offset so the reveal reads as decoded, not wiped. */
  jitter: number;
}

export function wordmarkCells(): WordmarkCell[] {
  const cells: WordmarkCell[] = [];
  WORDMARK_GLYPHS.forEach((glyph, index) => {
    const offset = index * (GLYPH_WIDTH + GLYPH_GAP);
    glyph.forEach((row, y) => {
      for (let column = 0; column < row.length; column += 1) {
        if (row[column] !== '#') continue;
        const x = offset + column;
        cells.push({ x, y, letter: index, jitter: Math.abs((x * 73856093) ^ (y * 19349663)) % 7 });
      }
    });
  });
  return cells;
}
