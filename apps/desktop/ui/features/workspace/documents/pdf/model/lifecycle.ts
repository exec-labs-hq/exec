/** Caps rendered backing-store resolution so a zoomed page remains bounded. */
const MAX_RENDER_SCALE = 2;
const OVERSCAN_PAGES = 1;
const MAX_WINDOW_PAGES = 12;

export function pageWindow(
  visible: { first: number; last: number },
  pageCount: number,
): number[] {
  const first = Math.max(1, visible.first - OVERSCAN_PAGES);
  const last = Math.min(pageCount, visible.last + OVERSCAN_PAGES, first + MAX_WINDOW_PAGES - 1);
  const pages: number[] = [];
  for (let page = first; page <= last; page += 1) pages.push(page);
  return pages;
}

export function renderScale(devicePixelRatio: number): number {
  return Math.min(devicePixelRatio || 1, MAX_RENDER_SCALE);
}

export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export interface TextPiece {
  itemIndex: number;
  start: number;
  end: number;
}

export interface PageText {
  text: string;
  pieces: TextPiece[];
}

export const EMPTY_PAGE_TEXT: PageText = { text: '', pieces: [] };

/** Reconstruct readable words from positioned PDF glyph runs. */
export function extractPageText(items: readonly unknown[]): PageText {
  let text = '';
  const pieces: TextPiece[] = [];
  let previous: { endX: number; y: number; height: number } | null = null;

  items.forEach((raw, itemIndex) => {
    const item = raw as {
      str?: string;
      width?: number;
      height?: number;
      hasEOL?: boolean;
      transform?: number[];
    };
    if (typeof item.str !== 'string') return;

    const transform = item.transform ?? [];
    const x = transform[4] ?? 0;
    const y = transform[5] ?? 0;
    const height = item.height || Math.abs(transform[3] ?? 0) || 1;
    if (previous && item.str.length > 0) {
      const sameLine = Math.abs(y - previous.y) <= height * 0.5;
      const gap = x - previous.endX;
      if (!sameLine) text += '\n';
      else if (!/\s$/.test(text) && !/^\s/.test(item.str) && gap > height * 0.25) text += ' ';
    }
    const start = text.length;
    text += item.str;
    pieces.push({ itemIndex, start, end: text.length });
    if (item.hasEOL) {
      text += '\n';
      previous = null;
    } else {
      previous = { endX: x + (item.width ?? 0), y, height };
    }
  });

  return { text, pieces };
}
