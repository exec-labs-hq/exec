import type { ViewportRect } from './viewport-report.js';

const MAX_OBSTACLES = 16;

/** Clip the existing pane-local chrome snapshot before converting it to document space. */
export function viewportObstacles(
  toDocument: (x: number, y: number) => { x: number; y: number },
  size: { width: number; height: number },
  obstacles: readonly ViewportRect[] = [],
): ViewportRect[] | null {
  if (obstacles.length > MAX_OBSTACLES) return null;
  const result: ViewportRect[] = [];
  for (const rect of obstacles) {
    if (!Object.values(rect).every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) return null;
    const left = Math.max(0, rect.x), top = Math.max(0, rect.y);
    const right = Math.min(size.width, rect.x + rect.width);
    const bottom = Math.min(size.height, rect.y + rect.height);
    if (right <= left || bottom <= top) continue;
    const origin = toDocument(left, top), far = toDocument(right, bottom);
    const documentRect = {
      x: origin.x, y: origin.y, width: far.x - origin.x, height: far.y - origin.y,
    };
    if (!Object.values(documentRect).every(Number.isFinite) || documentRect.width <= 0 || documentRect.height <= 0) return null;
    result.push(documentRect);
  }
  return result;
}
