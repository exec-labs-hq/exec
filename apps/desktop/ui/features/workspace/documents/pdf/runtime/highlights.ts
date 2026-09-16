import type { TextPiece } from '../model/lifecycle.js';

export const FIND_HIGHLIGHT = 'exec-find';
export const ACTIVE_FIND_HIGHLIGHT = 'exec-find-active';

interface HighlightRegistry {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
}

function registry(): HighlightRegistry | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const highlights = css?.highlights;
  return highlights && typeof globalThis.Highlight === 'function' ? highlights : null;
}

export function highlightsSupported(): boolean {
  return registry() !== null;
}

export function rangesForMatch(
  divs: readonly HTMLElement[],
  pieces: readonly TextPiece[],
  start: number,
  end: number,
): Range[] {
  const ranges: Range[] = [];
  for (const piece of pieces) {
    const from = Math.max(start, piece.start);
    const to = Math.min(end, piece.end);
    if (from >= to) continue;
    const node = divs[piece.itemIndex]?.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) continue;
    const length = node.textContent?.length ?? 0;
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

export function paintHighlights(all: readonly Range[], active: readonly Range[]): void {
  const highlights = registry();
  if (!highlights) return;
  const Highlight = globalThis.Highlight as new (...ranges: Range[]) => unknown;
  highlights.set(FIND_HIGHLIGHT, new Highlight(...all));
  highlights.set(ACTIVE_FIND_HIGHLIGHT, new Highlight(...active));
}

export function clearHighlights(): void {
  const highlights = registry();
  if (!highlights) return;
  highlights.delete(FIND_HIGHLIGHT);
  highlights.delete(ACTIVE_FIND_HIGHLIGHT);
}
