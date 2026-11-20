export const TIMELINE_MEMORY_LIMIT = 64;
export const DEFAULT_DOCK_HEIGHT = 240;
export const MIN_DOCK_HEIGHT = 160;
export const MAX_DOCK_HEIGHT_RATIO = 0.6;
export const HEADER_COLUMN_WIDTH = 120;
export const RULER_HEIGHT = 20;
export const TRACK_ROW_HEIGHT = 40;
export const VIDEO_TRACK_ROW_HEIGHT = 48;
export const RESIZE_HANDLE_HEIGHT = 4;

export interface RememberedTimelineState {
  readonly open: boolean;
  readonly dockHeight: number;
  readonly pxPerFrame: number;
  readonly scrollX: number;
}

const DEFAULT_STATE: RememberedTimelineState = {
  open: false,
  dockHeight: DEFAULT_DOCK_HEIGHT,
  pxPerFrame: 2,
  scrollX: 0,
};

const memory = new Map<string, RememberedTimelineState>();

export function clampDockHeight(height: number, containerHeight?: number): number {
  if (!Number.isFinite(height)) return DEFAULT_DOCK_HEIGHT;
  const maxPx =
    containerHeight !== undefined && Number.isFinite(containerHeight) && containerHeight > 0
      ? Math.max(MIN_DOCK_HEIGHT, Math.floor(containerHeight * MAX_DOCK_HEIGHT_RATIO))
      : 720;
  return Math.max(MIN_DOCK_HEIGHT, Math.min(maxPx, Math.round(height)));
}

export function rememberTimelineState(
  projectId: string,
  patch: Partial<RememberedTimelineState>,
): RememberedTimelineState {
  if (!projectId) return DEFAULT_STATE;
  const prev = memory.get(projectId) ?? DEFAULT_STATE;
  const next: RememberedTimelineState = {
    open: patch.open ?? prev.open,
    dockHeight: clampDockHeight(patch.dockHeight ?? prev.dockHeight),
    pxPerFrame:
      patch.pxPerFrame !== undefined && Number.isFinite(patch.pxPerFrame) && patch.pxPerFrame > 0
        ? patch.pxPerFrame
        : prev.pxPerFrame,
    scrollX:
      patch.scrollX !== undefined && Number.isFinite(patch.scrollX)
        ? Math.max(0, patch.scrollX)
        : prev.scrollX,
  };
  memory.delete(projectId);
  memory.set(projectId, next);
  while (memory.size > TIMELINE_MEMORY_LIMIT) {
    const oldest = memory.keys().next();
    if (oldest.done) break;
    memory.delete(oldest.value);
  }
  return next;
}

export function recallTimelineState(projectId: string): RememberedTimelineState | null {
  return projectId ? (memory.get(projectId) ?? null) : null;
}

export function clearTimelineDockMemory(): void {
  memory.clear();
}
