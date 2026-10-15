export const REPORT_INTERVAL_MS = 250;
export const MAX_REPORTED_SELECTION = 1000;

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface ViewportReport {
  pageId: string;
  rect: ViewportRect;
  obstacles: readonly ViewportRect[];
}

/** Document-space bounds of the actual canvas CSS size; null until measured. */
export function viewportRect(
  toDocument: (x: number, y: number) => { x: number; y: number },
  size: { width: number; height: number },
): ViewportRect | null {
  const { width, height } = size;
  if (!(width > 0) || !(height > 0)) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  const origin = toDocument(0, 0);
  const far = toDocument(width, height);
  const rect = {
    x: origin.x,
    y: origin.y,
    width: far.x - origin.x,
    height: far.y - origin.y,
  };
  return Object.values(rect).every(Number.isFinite) &&
    rect.width > 0 &&
    rect.height > 0
    ? rect
    : null;
}

export function boundedSelection(ids: Iterable<string>): string[] {
  const result: string[] = [];
  for (const id of ids) {
    if (result.length >= MAX_REPORTED_SELECTION) break;
    result.push(id);
  }
  return result;
}

export function sameReport(a: ViewportReport | null, b: ViewportReport): boolean {
  return (
    a !== null &&
    a.pageId === b.pageId &&
    a.rect.x === b.rect.x &&
    a.rect.y === b.rect.y &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height &&
    a.obstacles.length === b.obstacles.length &&
    a.obstacles.every((rect, index) => {
      const other = b.obstacles[index];
      return other !== undefined && rect.x === other.x && rect.y === other.y &&
        rect.width === other.width && rect.height === other.height;
    })
  );
}

export function sameIds(a: readonly string[] | null, b: readonly string[]): boolean {
  return a !== null && a.length === b.length && a.every((id, i) => id === b[i]);
}
