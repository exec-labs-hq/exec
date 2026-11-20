import {
  DEFAULT_DOCK_HEIGHT,
  MAX_DOCK_HEIGHT_RATIO,
  MIN_DOCK_HEIGHT,
  TIMELINE_MEMORY_LIMIT,
} from './layout.js';

export * from './layout.js';

export type TimelineUiMode = 'dock' | 'expanded';

export interface TimelineUiState {
  readonly zoom: number;
  readonly scrollX: number;
  readonly selection: ReadonlySet<string>;
  readonly mode: TimelineUiMode;
  readonly dockHeight: number;
  readonly snap: boolean;
  readonly ripple: boolean;
  readonly trackHeights: Readonly<Record<string, number>>;
}

export interface RememberedTimelineState {
  readonly open: boolean;
  readonly mode: TimelineUiMode;
  readonly dockHeight: number;
  readonly pxPerFrame: number;
  readonly scrollX: number;
  readonly snap: boolean;
  readonly ripple: boolean;
  readonly fpsRoundingConfirmed: boolean;
  readonly trackHeights: Readonly<Record<string, number>>;
}

const DEFAULT_STATE: RememberedTimelineState = {
  open: false,
  mode: 'dock',
  dockHeight: DEFAULT_DOCK_HEIGHT,
  pxPerFrame: 2,
  scrollX: 0,
  snap: true,
  ripple: false,
  fpsRoundingConfirmed: false,
  trackHeights: {},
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
    mode: patch.mode ?? prev.mode,
    dockHeight: clampDockHeight(patch.dockHeight ?? prev.dockHeight),
    pxPerFrame:
      patch.pxPerFrame !== undefined && Number.isFinite(patch.pxPerFrame) && patch.pxPerFrame > 0
        ? patch.pxPerFrame
        : prev.pxPerFrame,
    scrollX: patch.scrollX !== undefined && Number.isFinite(patch.scrollX) ? Math.max(0, patch.scrollX) : prev.scrollX,
    snap: patch.snap ?? prev.snap,
    ripple: patch.ripple ?? prev.ripple,
    fpsRoundingConfirmed: patch.fpsRoundingConfirmed ?? prev.fpsRoundingConfirmed,
    trackHeights: patch.trackHeights ?? prev.trackHeights,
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
