export const ZOOM_STOPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

export type ZoomMode =
  | { kind: 'fixed'; scale: number }
  | { kind: 'fitWidth' }
  | { kind: 'fitPage' };

export interface PageBox { width: number; height: number; }
export interface ViewportBox { width: number; height: number; }

export function resolveScale(mode: ZoomMode, page: PageBox, viewport: ViewportBox): number {
  if (mode.kind === 'fixed') return mode.scale;
  if (page.width <= 0 || page.height <= 0) return 1;
  const usableWidth = Math.max(1, viewport.width - 48);
  const usableHeight = Math.max(1, viewport.height - 48);
  const scale = mode.kind === 'fitWidth'
    ? usableWidth / page.width
    : Math.min(usableWidth / page.width, usableHeight / page.height);
  return Math.min(4, Math.max(0.5, scale));
}

export function stepZoom(current: number, direction: -1 | 1): number {
  if (direction === 1) return ZOOM_STOPS.find((stop) => stop > current + 0.001) ?? 4;
  return ZOOM_STOPS.filter((stop) => stop < current - 0.001).at(-1) ?? 0.5;
}

export function zoomLabel(mode: ZoomMode, resolved: number): string {
  if (mode.kind === 'fitWidth') return 'Fit width';
  if (mode.kind === 'fitPage') return 'Fit page';
  return `${Math.round(resolved * 100)}%`;
}
