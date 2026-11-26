// Adapted from HyperFrames (@hyperframes/studio 0.9.46, commit f5873b80892274cb4cfc063f680bbe539c396baf, Apache-2.0):
// packages/studio/src/utils/{timelineDropTrackInsert,timelineAssetDrop}.ts and
// packages/studio/src/player/components/timelineDropIndicator.ts. See packages/editor/UPSTREAM.md.
import { MAX_TRACKS, MAX_VIDEO_OVERLAY_LAYERS, type Clip, type Fps, type Timeline, type TrackKind } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { assetDurationFrames, assetSourcePayload, isAssetCompatibleWithTrack, nextUniqueTrackId, type TimelineAssetItem } from './asset-items.js';
import { RULER_HEIGHT, trackRowHeight } from './layout.js';
import { snapFrame } from './snap.js';
import type { VisibleFrameRange } from './visible-range.js';
import { pxToFrame } from './zoom.js';

export interface TimelineDropInsertionLineState {
  readonly frame: number;
  readonly trackId: string | null;
  readonly topPx: number;
  readonly heightPx: number;
  readonly rowEdgeY: number | null;
}

export interface TimelineDropPlan {
  readonly indicator: TimelineDropInsertionLineState;
  readonly ops: TimelineEditOp[];
}

function resolveNearestFreeStart(clips: readonly Clip[], desiredStart: number, dur: number): number {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  let candidate = Math.max(0, Math.round(desiredStart));
  for (const clip of sorted) {
    if (candidate + dur <= clip.start) break;
    if (candidate < clip.start + clip.dur) candidate = clip.start + clip.dur;
  }
  return candidate;
}

function appendSequentialPlaces(
  ops: TimelineEditOp[], trackId: string, kind: TrackKind, items: readonly TimelineAssetItem[],
  existing: readonly Clip[], startFrame: number, fps: Fps,
): number {
  let cursor = startFrame;
  let firstStart = startFrame;
  let placed = 0;
  for (const item of items.slice(0, 60)) {
    if (!isAssetCompatibleWithTrack(item, kind)) continue;
    const dur = assetDurationFrames(item, fps);
    if (existing.length > 0) cursor = resolveNearestFreeStart(existing, cursor, dur);
    if (placed === 0) firstStart = cursor;
    ops.push({ op: 'place', track: trackId, start: cursor, clip: { type: 'media', mediaKind: item.mediaKind, dur, src: assetSourcePayload(item) } });
    cursor += dur;
    placed += 1;
  }
  return firstStart;
}

export function planTimelineDropInsert(args: {
  readonly timeline: Timeline; readonly items: readonly TimelineAssetItem[];
  readonly trackAreaX: number; readonly trackAreaY: number; readonly pxPerFrame: number;
  readonly trackHeights: Readonly<Record<string, number>>; readonly snap: boolean;
  readonly playheadFrame: number; readonly visibleRange: VisibleFrameRange;
}): TimelineDropPlan | null {
  const first = args.items[0];
  if (!first) return null;
  const { timeline, pxPerFrame, trackHeights, trackAreaY: y } = args;
  const fps = timeline.settings.fps;
  const snapped = snapFrame(pxToFrame(Math.max(0, args.trackAreaX), pxPerFrame), {
    enabled: args.snap, pxPerFrame, playheadFrame: args.playheadFrame, clips: timeline.clips, visibleRange: args.visibleRange,
  });
  let yCursor = RULER_HEIGHT;
  const rows = timeline.tracks.map((t) => {
    const height = trackRowHeight(t.kind, trackHeights[t.id]);
    const row = { id: t.id, kind: t.kind, locked: t.locked, top: yCursor, height };
    yCursor += height;
    return row;
  });

  const hitRow = rows.find((r) => y >= r.top + 4 && y <= r.top + r.height - 4);
  const ops: TimelineEditOp[] = [];
  const needKind: TrackKind = first.mediaKind === 'audio' ? 'music' : 'video';
  const videoLayers = timeline.tracks.filter((t) => t.kind === 'video' || t.kind === 'overlay').length;
  const canCreate = timeline.tracks.length < MAX_TRACKS && (needKind !== 'video' || videoLayers < MAX_VIDEO_OVERLAY_LAYERS);

  const targetRow = hitRow && !hitRow.locked && isAssetCompatibleWithTrack(first, hitRow.kind)
    ? hitRow : !canCreate ? rows.find((r) => !r.locked && isAssetCompatibleWithTrack(first, r.kind)) : undefined;
  if (targetRow) {
    const firstStart = appendSequentialPlaces(ops, targetRow.id, targetRow.kind, args.items, timeline.clips.filter((c) => c.track === targetRow.id), Math.max(0, Math.round(snapped.frame)), fps);
    return ops.length > 0 ? { indicator: { frame: firstStart, trackId: targetRow.id, topPx: targetRow.top, heightPx: targetRow.height, rowEdgeY: null }, ops } : null;
  }
  if (!canCreate) return null;

  const aboveIdx = rows.findIndex((r) => y < r.top + r.height / 2);
  const insertAt = aboveIdx >= 0 ? aboveIdx : rows.length;
  const edgeY = aboveIdx >= 0 ? rows[aboveIdx]!.top : yCursor;
  const newTrackId = nextUniqueTrackId(timeline.tracks, `t_${needKind}`);
  ops.push({ op: 'track_add', id: newTrackId, kind: needKind, at: insertAt });
  const firstStart = appendSequentialPlaces(ops, newTrackId, needKind, args.items, [], Math.max(0, Math.round(snapped.frame)), fps);
  return { indicator: { frame: firstStart, trackId: null, topPx: RULER_HEIGHT, heightPx: Math.max(40, yCursor - RULER_HEIGHT), rowEdgeY: edgeY }, ops };
}
