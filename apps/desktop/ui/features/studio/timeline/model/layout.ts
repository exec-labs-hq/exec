export const TIMELINE_MEMORY_LIMIT = 64;
export const DEFAULT_DOCK_HEIGHT = 240;
export const MIN_DOCK_HEIGHT = 160;
export const MAX_DOCK_HEIGHT_RATIO = 0.6;
export const HEADER_COLUMN_WIDTH = 120;
export const PLAYER_COLUMN_WIDTH = 208;
export const ASSETS_TRAY_WIDTH = 216;
export const INSPECTOR_COLUMN_WIDTH = 264;
export const DOCK_POPOVER_WIDTH = 272;
export const RULER_HEIGHT = 20;
export const TRACK_ROW_HEIGHT = 40;
export const VIDEO_TRACK_ROW_HEIGHT = 48;
export const RESIZE_HANDLE_HEIGHT = 4;
export const TRIM_HANDLE_WIDTH = 6;
export const TRANSITION_HANDLE_SIZE = 14;
export const MIN_CLIP_WIDTH_PX = 6;
export const SNAP_THRESHOLD_PX = 8;
export const VISIBLE_MARGIN_SECONDS = 1;
export const TRACK_OVERSCAN_PX = 96;
export const MAX_RENDERED_CLIPS = 60;
export const SPRITE_CACHE_MAX_BYTES = 16 * 1024 * 1024;
export const PEAKS_CACHE_MAX_BYTES = 4 * 1024 * 1024;
export const PEAKS_BUCKET_MS = 20;
export const DEFAULT_VIEWPORT_WIDTH_PX = 800;
export const DEFAULT_VIEWPORT_HEIGHT_PX = 240;
export const DEFAULT_IMAGE_SECONDS = 3;
export const TIMELINE_ASSET_MIME = 'application/x-exec-timeline-asset';

export function trackRowHeight(kind: string, customHeight?: number): number {
  if (customHeight !== undefined && Number.isFinite(customHeight) && customHeight >= 24) {
    return Math.round(customHeight);
  }
  return kind === 'video' ? VIDEO_TRACK_ROW_HEIGHT : TRACK_ROW_HEIGHT;
}
