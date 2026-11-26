import type { Fps } from 'exec-video/model';
import { frameToPx } from './zoom.js';

/** Empty room after the last frame, as a share of the film, so the end never sits against the right edge. */
const TRAILING_HEADROOM = 1.2;
const MIN_EXTENT_SECONDS = 10;
/** Room kept past a clip being dragged or trimmed, so the timeline keeps growing as the clip is pushed along. */
const DRAG_END_MARGIN_PX = 240;
const GUTTER_PX = 96;
/** How close to an edge the pointer must be before the timeline scrolls on its own, and the fastest it scrolls. */
const EDGE_ZONE_PX = 56;
const EDGE_MAX_STEP_PX = 24;

/**
 * The scrollable width of the lanes: the viewport, the film with its trailing room, or a live drag's end plus a
 * margin, whichever is widest. Only the drawn extent grows; clips keep their frames.
 */
export function timelineContentWidthPx(args: {
  readonly durationF: number;
  readonly fps: Fps;
  readonly pxPerFrame: number;
  readonly viewportPx: number;
  readonly dragEndFrame?: number | null;
}): number {
  const film = frameToPx(Math.max(args.durationF * TRAILING_HEADROOM, args.fps * MIN_EXTENT_SECONDS), args.pxPerFrame) + GUTTER_PX;
  const drag = args.dragEndFrame == null ? 0 : frameToPx(args.dragEndFrame, args.pxPerFrame) + DRAG_END_MARGIN_PX;
  return Math.ceil(Math.max(args.viewportPx, film, drag));
}

/** Pixels to scroll this frame for a pointer at `pos` within [start, end]: 0 in the middle, faster nearer the edge. */
export function edgeScrollStep(pos: number, start: number, end: number): number {
  if (!(end - start > 2 * EDGE_ZONE_PX)) return 0;
  const intoStart = start + EDGE_ZONE_PX - pos;
  if (intoStart > 0) return -Math.round(EDGE_MAX_STEP_PX * Math.min(1, intoStart / EDGE_ZONE_PX) ** 2);
  const intoEnd = pos - (end - EDGE_ZONE_PX);
  return intoEnd > 0 ? Math.round(EDGE_MAX_STEP_PX * Math.min(1, intoEnd / EDGE_ZONE_PX) ** 2) : 0;
}
