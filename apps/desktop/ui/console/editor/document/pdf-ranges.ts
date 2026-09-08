/**
 * Splitting a byte range into requests a single response can carry.
 *
 * Kept separate from the transport so it can be tested on its own. The transport
 * cannot be, because the module it lives in loads a bundled worker that only
 * exists inside a build.
 */

/** One request's worth of a larger range, half-open. */
export interface RangeChunk {
  from: number;
  to: number;
}

/**
 * Divides `[begin, end)` into consecutive chunks of at most `max` bytes.
 *
 * PDF.js expects exactly the bytes it asked for, so a range too large for one
 * response cannot simply be answered with fewer. Splitting keeps both contracts:
 * no single response has to be oversized, and the library still receives the
 * complete range it requested.
 */
export function splitRange(begin: number, end: number, max: number): RangeChunk[] {
  if (end <= begin || max <= 0) return [];
  const chunks: RangeChunk[] = [];
  for (let from = begin; from < end; from += max) {
    chunks.push({ from, to: Math.min(end, from + max) });
  }
  return chunks;
}
