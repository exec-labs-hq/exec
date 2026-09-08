/**
 * Marking search matches on the rendered page.
 *
 * A find bar that reports "3 of 47" and then leaves the person to scan the page
 * themselves has told them a number, not shown them a result. This is the part
 * that turns a count into an answer.
 *
 * Matches are drawn with the highlight registry rather than by editing the text
 * layer. That matters for more than tidiness: the text layer is what selection,
 * copy and screen readers read from, and splitting its elements to wrap a match
 * would change the text those tools see. Highlighting through ranges paints over
 * the layer without altering a single node in it.
 *
 * Where the registry is unavailable the viewer keeps working and simply does not
 * paint. Paging to the match still happens, so search degrades to what it did
 * before rather than breaking.
 */
import type { TextPiece } from './pdf-lifecycle.js';

/** The names the stylesheet paints. Every match, and the one being looked at. */
export const FIND_HIGHLIGHT = 'exec-find';
export const ACTIVE_FIND_HIGHLIGHT = 'exec-find-active';

interface HighlightRegistry {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
}

/** The registry, or `null` on an engine that does not provide one. */
function registry(): HighlightRegistry | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const highlights = css?.highlights;
  if (!highlights || typeof globalThis.Highlight !== 'function') return null;
  return highlights;
}

export function highlightsSupported(): boolean {
  return registry() !== null;
}

/**
 * Builds the ranges covering one match.
 *
 * A match does not respect item boundaries. "Annual Report" can be one item, or
 * two, or five if the font changes mid-word, so a match becomes one range per
 * item it touches rather than a single range that assumes they are contiguous.
 */
export function rangesForMatch(
  divs: readonly HTMLElement[],
  pieces: readonly TextPiece[],
  start: number,
  end: number,
): Range[] {
  const ranges: Range[] = [];

  for (const piece of pieces) {
    // Half-open intersection. A piece that merely touches the boundary
    // contributes nothing and must not produce an empty range.
    const from = Math.max(start, piece.start);
    const to = Math.min(end, piece.end);
    if (from >= to) continue;

    const element = divs[piece.itemIndex];
    const node = element?.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) continue;

    const length = node.textContent?.length ?? 0;
    // The rendered element and the extracted string are produced from the same
    // item, but clamping keeps a disagreement between them from throwing.
    const localStart = Math.min(from - piece.start, length);
    const localEnd = Math.min(to - piece.start, length);
    if (localStart >= localEnd) continue;

    const range = document.createRange();
    range.setStart(node, localStart);
    range.setEnd(node, localEnd);
    ranges.push(range);
  }

  return ranges;
}

/**
 * Paints every match, and paints the current one differently.
 *
 * Two registrations rather than one, because "where are all the matches" and
 * "which one am I on" are different questions and answering them in the same
 * colour answers neither.
 */
export function paintHighlights(all: readonly Range[], active: readonly Range[]): void {
  const highlights = registry();
  if (!highlights) return;
  const Highlight = globalThis.Highlight as new (...ranges: Range[]) => unknown;
  highlights.set(FIND_HIGHLIGHT, new Highlight(...all));
  highlights.set(ACTIVE_FIND_HIGHLIGHT, new Highlight(...active));
}

/** Removes every mark. Called when find closes or the document changes. */
export function clearHighlights(): void {
  const highlights = registry();
  if (!highlights) return;
  highlights.delete(FIND_HIGHLIGHT);
  highlights.delete(ACTIVE_FIND_HIGHLIGHT);
}
