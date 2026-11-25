import { WORDMARK_ROWS, GLYPH_GAP, GLYPH_WIDTH, type WordmarkCell } from './execWordmarkGrid.js';

/**
 * Hover dissolve for one glyph. The glyph breaks into 2x2-unit chunks (big
 * enough to read as particles at logo size); chunks near the glyph's middle
 * row break first and every chunk flies radially off the glyph centre,
 * forming a tight ring. Leaving plays the schedule mirrored.
 */

export const CHUNK = 2;

/** ms of dissolve delay per unit of distance from the glyph centre. */
const MS_PER_ROW = 22;
const MS_PER_COLUMN = 5;
const JITTER_MS = 56;
const MIN_DISTANCE = 2;
const RADIAL_GAIN = 0.45;
const SCATTER = 2.5;

export interface DissolveChunk {
  key: string;
  cells: WordmarkCell[];
  /** Flight offset in viewBox units. */
  dx: number;
  dy: number;
  dissolveDelay: number;
  returnDelay: number;
}

/** Longest dissolve delay any chunk can get; returns run on the mirrored schedule. */
export const MAX_DISSOLVE_DELAY = Math.ceil((WORDMARK_ROWS / 2) * MS_PER_ROW + (GLYPH_WIDTH / 2) * MS_PER_COLUMN + JITTER_MS);

/** Deterministic 0-1 noise so the scatter is stable across renders and tests. */
function noise(x: number, y: number, salt: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + salt * 74.7) * 43758.5453;
  return n - Math.floor(n);
}

function toChunk(key: string, cells: WordmarkCell[], letter: number): DissolveChunk {
  const cx = letter * (GLYPH_WIDTH + GLYPH_GAP) + GLYPH_WIDTH / 2;
  const cy = WORDMARK_ROWS / 2;
  const x = cells.reduce((sum, cell) => sum + cell.x + 0.5, 0) / cells.length;
  const y = cells.reduce((sum, cell) => sum + cell.y + 0.5, 0) / cells.length;
  const vx = x - cx;
  const vy = y - cy;
  const radius = Math.hypot(vx, vy);
  // Slight angular wobble keeps the ring organic instead of a perfect starburst.
  const angle = Math.atan2(vy, vx) + (noise(x, y, 1) - 0.5) * 0.5;
  const distance = MIN_DISTANCE + radius * RADIAL_GAIN + noise(x, y, 2) * SCATTER;
  const delay = Math.round(Math.abs(vy) * MS_PER_ROW + Math.abs(vx) * MS_PER_COLUMN + noise(x, y, 3) * JITTER_MS);
  return {
    key,
    cells,
    dx: Math.round(Math.cos(angle) * distance * 100) / 100,
    dy: Math.round(Math.sin(angle) * distance * 100) / 100,
    dissolveDelay: delay,
    returnDelay: MAX_DISSOLVE_DELAY - delay,
  };
}

/** Group one glyph's cells into 2x2 chunks with their flight plan. */
export function dissolveChunks(cells: WordmarkCell[]): DissolveChunk[] {
  const groups = new Map<string, WordmarkCell[]>();
  for (const cell of cells) {
    const key = `${Math.floor(cell.x / CHUNK)}:${Math.floor(cell.y / CHUNK)}`;
    groups.set(key, [...(groups.get(key) ?? []), cell]);
  }
  return [...groups].map(([key, group]) => toChunk(key, group, group[0]!.letter));
}
