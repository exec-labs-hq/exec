export interface RememberedViewport {
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
}

/** Design PRD: the last viewport of each page of each open tab, kept in UI memory for this session only. */
export const VIEWPORT_MEMORY_LIMIT = 64;
const memory = new Map<string, RememberedViewport>();

const valid = (view: RememberedViewport) =>
  Number.isFinite(view.panX) && Number.isFinite(view.panY) && Number.isFinite(view.zoom) && view.zoom > 0;

/** Least recently used entries leave first, so the memory never grows with the number of canvases opened. */
export function rememberViewport(key: string, view: RememberedViewport): void {
  if (!valid(view)) return;
  memory.delete(key);
  memory.set(key, { panX: view.panX, panY: view.panY, zoom: view.zoom });
  while (memory.size > VIEWPORT_MEMORY_LIMIT) {
    const oldest = memory.keys().next();
    if (oldest.done) break;
    memory.delete(oldest.value);
  }
}

export function recallViewport(key: string): RememberedViewport | null {
  return memory.get(key) ?? null;
}

export function clearViewportMemory(): void {
  memory.clear();
}
