export const TIMELINE_MEMORY_LIMIT = 64;
export const DEFAULT_DOCK_HEIGHT = 280;
export const MIN_DOCK_HEIGHT = 160;
export const MAX_DOCK_HEIGHT_RATIO = 0.6;
/** The track rail: a kind tile, the lane's name, and its lock and mute toggles; the rest of its controls open in a panel. */
export const HEADER_COLUMN_WIDTH = 120;
/** The widest the dock's monitor grows; its height follows the dock and its width the film's aspect. */
export const PLAYER_COLUMN_WIDTH = 400;
export const ASSETS_TRAY_WIDTH = 272;
export const INSPECTOR_COLUMN_WIDTH = 264;
export const DOCK_POPOVER_WIDTH = 272;
/** Below this dock width side panels become overlays and the player shrinks. Matches the canvas chrome's NARROW_PANE. */
export const COMPACT_DOCK_WIDTH = 720;
export const PLAYER_COLUMN_COMPACT_WIDTH = 160;
const VIEWER_PAD_PX = 8;

/**
 * Width of the dock's monitor column in container-query units of the dock body: as wide as the body's height
 * allows at the film's aspect, capped, so the picture is never letterboxed inside its frame. Pure CSS: no
 * measuring on resize.
 */
export function dockViewerWidthCss(capPx: number, width: number, height: number): string {
  const pad = VIEWER_PAD_PX * 2;
  return `min(${capPx}px, calc((100cqh - ${pad}px) * ${width} / ${height} + ${pad}px))`;
}

/** The largest box of the film's aspect that fits the enclosing size container (the expanded monitor). */
export function fitViewerWidthCss(width: number, height: number): string {
  return `min(100cqw, calc(100cqh * ${width} / ${height}))`;
}
/** At or above this dock width zoom sits on the bar; below it, in the options menu, so the bar never crowds. */
export const ZOOM_BAR_DOCK_WIDTH = 960;
export const RULER_HEIGHT = 28;
export const TRACK_ROW_HEIGHT = 48;
export const VIDEO_TRACK_ROW_HEIGHT = 56;
export const RESIZE_HANDLE_HEIGHT = 4;
export const TRIM_HANDLE_WIDTH = 6;
/** Height of the name row at the top of a clip; an audio waveform is drawn below it. */
export const AUDIO_LABEL_STRIP_PX = 18;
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
