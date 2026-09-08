/**
 * How large a document is drawn.
 *
 * Zoom is deliberately not a number. `Fit width` is not 137 percent: it is a
 * promise that the page keeps filling the pane as the pane changes size, and
 * storing the number it happens to equal right now would silently break that
 * promise the next time someone drags a split handle.
 *
 * So the mode is stored and the number is derived. The chrome shows the derived
 * percentage, which is what a person wants to read, while the behaviour follows
 * the mode.
 */

/** The percentage stops the stepper walks through. */
export const ZOOM_STOPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

export type ZoomMode =
  | { kind: 'fixed'; scale: number }
  | { kind: 'fitWidth' }
  | { kind: 'fitPage' };

/** Space left around a page so it never touches the pane edges. */
const PAGE_MARGIN = 48;

export interface PageBox {
  width: number;
  height: number;
}

export interface ViewportBox {
  width: number;
  height: number;
}

/**
 * The scale a mode resolves to for a given page and pane.
 *
 * Clamped to the same range the stepper offers, so a very narrow split pane
 * cannot drive a page down to an unreadable size, and a very wide one cannot
 * blow a small page up past the point where its raster looks soft.
 */
export function resolveScale(mode: ZoomMode, page: PageBox, viewport: ViewportBox): number {
  if (mode.kind === 'fixed') return mode.scale;
  if (page.width <= 0 || page.height <= 0) return 1;

  const usableWidth = Math.max(1, viewport.width - PAGE_MARGIN);
  const usableHeight = Math.max(1, viewport.height - PAGE_MARGIN);

  const scale =
    mode.kind === 'fitWidth'
      ? usableWidth / page.width
      : // Fit page must satisfy both axes, so it takes the tighter of the two.
        Math.min(usableWidth / page.width, usableHeight / page.height);

  const min = ZOOM_STOPS[0] ?? 0.5;
  const max = ZOOM_STOPS[ZOOM_STOPS.length - 1] ?? 4;
  return Math.min(max, Math.max(min, scale));
}

/**
 * The next stop in a direction.
 *
 * Stepping from a fit mode starts from whatever that fit currently resolves to,
 * so the first press moves somewhere adjacent to what is on screen rather than
 * jumping back to 100 percent.
 */
export function stepZoom(current: number, direction: -1 | 1): number {
  const stops = ZOOM_STOPS;
  if (direction === 1) {
    return stops.find((stop) => stop > current + 0.001) ?? stops[stops.length - 1] ?? 4;
  }
  const below = stops.filter((stop) => stop < current - 0.001);
  return below[below.length - 1] ?? stops[0] ?? 0.5;
}

/** What the chrome shows for a mode. */
export function zoomLabel(mode: ZoomMode, resolved: number): string {
  if (mode.kind === 'fitWidth') return 'Fit width';
  if (mode.kind === 'fitPage') return 'Fit page';
  return `${Math.round(resolved * 100)}%`;
}
