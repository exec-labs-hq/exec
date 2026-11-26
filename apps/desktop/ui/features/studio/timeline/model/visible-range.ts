import type { Clip, Fps, Track } from 'exec-video/model';
import { MAX_RENDERED_CLIPS, TRACK_OVERSCAN_PX, VISIBLE_MARGIN_SECONDS, trackRowHeight } from './layout.js';
import { clampZoom } from './zoom.js';

export interface VisibleFrameRange {
  readonly startFrame: number;
  readonly endFrame: number;
}

export interface PositionedTrack {
  readonly track: Track;
  readonly topPx: number;
  readonly heightPx: number;
}

export interface VisibleTrackSlice {
  readonly totalHeightPx: number;
  readonly items: readonly PositionedTrack[];
}

export function computeVisibleFrameRange(
  scrollX: number,
  viewportWidthPx: number,
  pxPerFrame: number,
  fps: Fps,
  marginSeconds = VISIBLE_MARGIN_SECONDS,
): VisibleFrameRange {
  const zoom = clampZoom(pxPerFrame);
  const safeScroll = Number.isFinite(scrollX) ? Math.max(0, scrollX) : 0;
  const safeWidth = Number.isFinite(viewportWidthPx) ? Math.max(0, viewportWidthPx) : 0;
  const marginFrames = Math.ceil(Math.max(0, marginSeconds) * fps);
  const startFrame = Math.max(0, Math.floor(safeScroll / zoom) - marginFrames);
  const endFrame = Math.max(startFrame, Math.ceil((safeScroll + safeWidth) / zoom) + marginFrames);
  return { startFrame, endFrame };
}

export function computeVisibleTracks(
  tracks: readonly Track[],
  scrollY: number,
  viewportHeightPx: number,
  trackHeights: Readonly<Record<string, number>> = {},
): VisibleTrackSlice {
  const safeScrollY = Number.isFinite(scrollY) ? Math.max(0, scrollY) : 0;
  const safeHeight = Number.isFinite(viewportHeightPx) ? Math.max(1, viewportHeightPx) : 240;
  const minY = Math.max(0, safeScrollY - TRACK_OVERSCAN_PX);
  const maxY = safeScrollY + safeHeight + TRACK_OVERSCAN_PX;
  const items: PositionedTrack[] = [];
  let cursor = 0;
  for (const track of tracks) {
    const heightPx = trackRowHeight(track.kind, trackHeights[track.id]);
    if (cursor + heightPx >= minY && cursor <= maxY) items.push({ track, topPx: cursor, heightPx });
    cursor += heightPx;
  }
  return { totalHeightPx: cursor, items };
}

export function selectVisibleClips(clips: readonly Clip[], range: VisibleFrameRange): Clip[] {
  return clips.filter((clip) => clip.start + clip.dur > range.startFrame && clip.start < range.endFrame);
}

export function budgetVisibleClipsByTrack(
  visibleTracks: readonly Track[],
  clipsByTrack: ReadonlyMap<string, readonly Clip[]>,
  range: VisibleFrameRange,
  selectedIds: ReadonlySet<string>,
  maxClips = MAX_RENDERED_CLIPS,
): ReadonlyMap<string, readonly Clip[]> {
  const raw = visibleTracks.map((t) => ({ id: t.id, list: selectVisibleClips(clipsByTrack.get(t.id) ?? [], range) }));
  const total = raw.reduce((acc, item) => acc + item.list.length, 0);
  const out = new Map<string, readonly Clip[]>();
  if (total <= maxClips) {
    for (const item of raw) out.set(item.id, item.list);
    return out;
  }
  const limit = Math.max(1, maxClips);
  let remaining = limit;
  for (let idx = 0; idx < raw.length; idx++) {
    const { id, list } = raw[idx]!;
    if (list.length === 0 || remaining <= 0) { out.set(id, []); continue; }
    const quota = idx === raw.length - 1 ? remaining : Math.max(1, Math.min(remaining, Math.round((list.length / total) * limit)));
    if (list.length <= quota) { out.set(id, list); remaining -= list.length; continue; }
    const picked = new Map<string, Clip>();
    for (const c of list) if (selectedIds.has(c.id) && picked.size < quota) picked.set(c.id, c);
    const fill = quota - picked.size;
    for (let k = 0; k < fill; k++) picked.set(list[Math.min(list.length - 1, Math.floor((k * list.length) / Math.max(1, fill)))]!.id, list[Math.min(list.length - 1, Math.floor((k * list.length) / Math.max(1, fill)))]!);
    const ordered = [...picked.values()].sort((a, b) => a.start - b.start);
    out.set(id, ordered);
    remaining -= ordered.length;
  }
  return out;
}
