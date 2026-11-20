import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Clip, Timeline, Track, TransitionKind } from 'exec-video/model';
import { editTimeline } from '../../api/timeline-edit.js';
import type { StudioTimelineEditResult, TimelineEditOp, TimelineSourceRef } from '../../../../platform/tauri/studio/timeline.js';
import {
  buildDuplicateOps,
  buildMoveOps,
  buildRemoveOps,
  buildReplaceSourceOps,
  buildSplitOps,
  buildTransitionOps,
  buildTrimOps,
} from '../model/ops-builders.js';
import { canDropClipOnTrack, clampEndTrimFrame, clampStartTrimFrame } from '../model/ops-helpers.js';
import { snapClipMove, snapFrame, type SnapGuideLine } from '../model/snap.js';
import type { VisibleFrameRange } from '../model/visible-range.js';
import { clampZoom } from '../model/zoom.js';
import { attachOwnerPointerDrag } from './pointer-drag.js';

export interface ClipDragPreview {
  readonly clipId: string;
  readonly start: number;
  readonly dur: number;
  readonly trackId: string;
}

export interface UseTimelineEditOptions {
  readonly projectId: string;
  readonly clientId: string;
  readonly timeline: Timeline;
  readonly pxPerFrame: number;
  readonly playheadFrame: number;
  readonly snap: boolean;
  readonly ripple: boolean;
  readonly selection: ReadonlySet<string>;
  readonly visibleRange: VisibleFrameRange;
}

export function useTimelineEdit(options: UseTimelineEditOptions) {
  const [dragPreview, setDragPreview] = useState<ClipDragPreview | null>(null);
  const [snapGuide, setSnapGuide] = useState<SnapGuideLine | null>(null);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => () => { cleanupDragRef.current?.(); }, []);

  const dispatchOps = useCallback(
    async (ops: readonly TimelineEditOp[]): Promise<StudioTimelineEditResult | null> => {
      if (ops.length === 0) return null;
      const { projectId, clientId } = latest.current;
      try { return await editTimeline({ project_id: projectId, client_id: clientId, ops }); }
      catch { return null; }
    },
    [],
  );

  const startClipMoveDrag = useCallback((clip: Clip, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const ownerDoc = event.currentTarget.ownerDocument;
    if (!ownerDoc) return;
    cleanupDragRef.current?.();

    const startClientX = event.clientX;
    let moved = false;
    let curStart = clip.start;
    let curTrackId = clip.track;
    let altCopy = event.altKey;

    cleanupDragRef.current = attachOwnerPointerDrag(ownerDoc, {
      onMove: (ev) => {
        const dx = ev.clientX - startClientX;
        if (!moved && Math.abs(dx) < 2) return;
        moved = true;
        altCopy = ev.altKey;
        const cur = latest.current;
        const zoom = clampZoom(cur.pxPerFrame);
        const snapped = snapClipMove(Math.max(0, clip.start + dx / zoom), clip.dur, {
          enabled: cur.snap, pxPerFrame: zoom, playheadFrame: cur.playheadFrame,
          clips: cur.timeline.clips, excludeClipIds: new Set([clip.id]), visibleRange: cur.visibleRange,
        });
        curStart = snapped.frame;
        const hovered = typeof ownerDoc.elementFromPoint === 'function'
          ? ownerDoc.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('[data-track-id]')
          : null;
        const candidateId = hovered?.getAttribute('data-track-id');
        const candidateTrack = candidateId ? cur.timeline.tracks.find((t) => t.id === candidateId) : undefined;
        curTrackId = canDropClipOnTrack(clip, candidateTrack) ? candidateTrack.id : clip.track;
        setDragPreview({ clipId: clip.id, start: curStart, dur: clip.dur, trackId: curTrackId });
        setSnapGuide(snapped.guide);
      },
      onEnd: (committed) => {
        cleanupDragRef.current = null;
        setDragPreview(null);
        setSnapGuide(null);
        if (!committed || !moved) return;
        const cur = latest.current;
        const ops = altCopy
          ? buildDuplicateOps({ timeline: cur.timeline, clipIds: [clip.id], targetStart: curStart, ripple: cur.ripple })
          : buildMoveOps({ timeline: cur.timeline, clipId: clip.id, targetStart: curStart, targetTrackId: curTrackId, ripple: cur.ripple });
        void dispatchOps(ops);
      },
    });
  }, [dispatchOps]);

  const startClipTrimDrag = useCallback((clip: Clip, edge: 'start' | 'end', event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const ownerDoc = event.currentTarget.ownerDocument;
    if (!ownerDoc) return;
    cleanupDragRef.current?.();

    const startClientX = event.clientX;
    const originEdge = edge === 'start' ? clip.start : clip.start + clip.dur;
    let moved = false;
    let curTarget = originEdge;

    cleanupDragRef.current = attachOwnerPointerDrag(ownerDoc, {
      onMove: (ev) => {
        const dx = ev.clientX - startClientX;
        if (!moved && Math.abs(dx) < 1) return;
        moved = true;
        const cur = latest.current;
        const zoom = clampZoom(cur.pxPerFrame);
        const snapped = snapFrame(Math.max(0, originEdge + dx / zoom), {
          enabled: cur.snap, pxPerFrame: zoom, playheadFrame: cur.playheadFrame,
          clips: cur.timeline.clips, excludeClipIds: new Set([clip.id]), visibleRange: cur.visibleRange,
        });
        const fps = cur.timeline.settings.fps;
        curTarget = edge === 'start' ? clampStartTrimFrame(clip, snapped.frame, fps) : clampEndTrimFrame(clip, snapped.frame, fps);
        const nextStart = edge === 'start' ? curTarget : clip.start;
        const nextDur = edge === 'start' ? clip.start + clip.dur - curTarget : curTarget - clip.start;
        setDragPreview({ clipId: clip.id, start: nextStart, dur: nextDur, trackId: clip.track });
        setSnapGuide(snapped.guide);
      },
      onEnd: (committed) => {
        cleanupDragRef.current = null;
        setDragPreview(null);
        setSnapGuide(null);
        if (!committed || !moved) return;
        const cur = latest.current;
        void dispatchOps(buildTrimOps({ timeline: cur.timeline, clipId: clip.id, edge, targetFrame: curTarget, ripple: cur.ripple }));
      },
    });
  }, [dispatchOps]);

  const splitAtPlayhead = useCallback(() => dispatchOps(buildSplitOps({ timeline: latest.current.timeline, playheadFrame: latest.current.playheadFrame, selection: latest.current.selection })), [dispatchOps]);
  const deleteSelected = useCallback((withRipple?: boolean) => dispatchOps(buildRemoveOps({ timeline: latest.current.timeline, clipIds: latest.current.selection, ripple: withRipple ?? latest.current.ripple })), [dispatchOps]);
  const duplicateSelected = useCallback(() => dispatchOps(buildDuplicateOps({ timeline: latest.current.timeline, clipIds: latest.current.selection, ripple: latest.current.ripple })), [dispatchOps]);
  const addTransition = useCallback((clipId: string, kind?: TransitionKind, frames?: number) => dispatchOps(buildTransitionOps({ timeline: latest.current.timeline, clipId, kind, frames, ripple: latest.current.ripple })), [dispatchOps]);
  const replaceClipSource = useCallback((clipId: string, src: TimelineSourceRef | { node: string }, keepTrim = true) => dispatchOps(buildReplaceSourceOps({ timeline: latest.current.timeline, clipId, src, keepTrim })), [dispatchOps]);
  const toggleTrackMute = useCallback((track: Track) => dispatchOps([{ op: 'track_set', id: track.id, muted: !track.muted }]), [dispatchOps]);
  const toggleTrackLock = useCallback((track: Track) => dispatchOps([{ op: 'track_set', id: track.id, locked: !track.locked }]), [dispatchOps]);
  const toggleTrackDuck = useCallback((track: Track) => dispatchOps([{
    op: 'track_set', id: track.id, duck: !track.duck, ...(track.duck ? {} : { duckDb: track.duckDb ?? -12 }),
  }]), [dispatchOps]);
  const setTrackGain = useCallback((trackId: string, gainDb: number) => dispatchOps([{ op: 'track_set', id: trackId, gainDb }]), [dispatchOps]);

  return {
    dragPreview, snapGuide, dispatchOps, startClipMoveDrag, startClipTrimDrag,
    splitAtPlayhead, deleteSelected, duplicateSelected, addTransition, replaceClipSource,
    toggleTrackMute, toggleTrackLock, toggleTrackDuck, setTrackGain,
  };
}
