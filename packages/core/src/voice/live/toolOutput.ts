/**
 * Turns a function's result into the text the model reads, within the host's byte cap.
 *
 * Why: the host refuses outputs over 16384 bytes. The cap is on the bytes that travel, so the
 * size is measured after JSON escaping (quotes, newlines and non-ASCII grow), and a cut must never
 * land inside a character. A cut result is still valid JSON the model can read.
 * How it fits: `ToolCalls` calls `boundedOutput` on every result.
 *
 * Plain English: if the answer is too long, say so politely and keep the start of it.
 */

/** The cap, in UTF-8 bytes of the output once it is escaped into a JSON string. */
export const MAX_OUTPUT_BYTES = 16_384;

/** Bytes the text takes as a JSON string value, quotes excluded. */
export const escapedBytes = (text: string): number => Buffer.byteLength(JSON.stringify(text)) - 2;

/** The longest start of `text` (whole characters only) for which `fits` is true. */
function longestPrefix(text: string, fits: (prefix: string) => boolean): string {
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(chars.slice(0, mid).join(''))) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join('');
}

export function boundedOutput(payload: unknown, ok: boolean): string {
  const full = JSON.stringify(payload) ?? 'null';
  if (escapedBytes(full) <= MAX_OUTPUT_BYTES) return full;
  const wrap = (preview: string): string => JSON.stringify({ ok, truncated: true, preview });
  return wrap(longestPrefix(full, (prefix) => escapedBytes(wrap(prefix)) <= MAX_OUTPUT_BYTES));
}
