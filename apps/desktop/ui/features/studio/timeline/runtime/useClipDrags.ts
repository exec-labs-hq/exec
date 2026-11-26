import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { Clip, Timeline } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { buildDuplicateOps, buildMoveOps, buildTrimOps } from '../model/ops-builders.js';
import { buildMoveToNewTrackOps, canAddTrackFor, NEW_TRACK_ID } from '../model/move-to-new-track.js';
import { canDropClipOnTrack, clampEndTrimFrame, clampStartTrimFrame } from '../model/ops-helpers.js';
import { snapClipMove, snapFrame, type SnapGuideLine } from '../model/snap.js';
import type { VisibleFrameRange } from '../model/visible-range.js';
import { clampZoom } from '../model/zoom.js';
import { createEdgeAutoScroll } from './edge-autoscroll.js';
import { attachOwnerPointerDrag } from './pointer-drag.js';

export interface ClipDragPreview {
  readonly clipId: string;
  readonly start: number;
  readonly dur: number;
  /** The track the clip would land on; `NEW_TRACK_ID` for the empty lane under the last track. */
  readonly trackId: string;
  readonly altCopy?: boolean;
  readonly trimEdge?: 'start' | 'end';
}

/** What a drag reads live from the timeline, so a drag always sees the latest edit. */
/** Where the pointer is, and how far the lanes have scrolled sideways since the drag began. */
interface DragPoint {
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly scrolled: number;
  readonly alt: boolean;
}

export interface ClipDragView {
  readonly timeline: Timeline;
  readonly pxPerFrame: number;
  readonly playheadFrame: number;
  readonly snap: boolean;
  readonly ripple: boolean;
  readonly visibleRange: VisibleFrameRange;
}

interface Ports {
  readonly view: RefObject<ClipDragView>;
  /** The lanes' scroll box: a drag carries the clip along when it scrolls, by hand or at an edge. */
  readonly scroller: RefObject<HTMLElement | null>;
  readonly dispatchOps: (ops: readonly TimelineEditOp[]) => Promise<unknown>;
}

/**
 * Moving and trimming clips by pointer. The timeline is endless: the pointer scrolls it at an edge, a clip can be
 * dropped on the empty lane under the last track to get a new one, and the drawn width follows a dragged end.
 */
export function useClipDrags({ view, scroller, dispatchOps }: Ports) {
  const [dragPreview, setDragPreview] = useState<ClipDragPreview | null>(null);
  const [snapGuide, setSnapGuide] = useState<SnapGuideLine | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { cleanupRef.current?.(); }, []);

  const begin = useCallback((event: ReactPointerEvent<HTMLElement>, step: (point: DragPoint) => void, onEnd: (committed: boolean) => void) => {
    const ownerDoc = event.currentTarget.ownerDocument;
    if (!ownerDoc) return;
    cleanupRef.current?.();
    const startX = event.clientX;
    const startScroll = scroller.current?.scrollLeft ?? 0;
    const last = { x: event.clientX, y: event.clientY, alt: event.altKey };
    const apply = () => step({ x: last.x, y: last.y, dx: last.x - startX, scrolled: (scroller.current?.scrollLeft ?? 0) - startScroll, alt: last.alt });
    const win = ownerDoc.defaultView;
    const edge = win ? createEdgeAutoScroll(win, () => scroller.current, apply) : null;
    cleanupRef.current = attachOwnerPointerDrag(ownerDoc, {
      onMove: (ev) => {
        last.x = ev.clientX;
        last.y = ev.clientY;
        last.alt = ev.altKey;
        apply();
        edge?.update(ev.clientX, ev.clientY);
      },
      onEnd: (committed) => {
        cleanupRef.current = null;
        edge?.stop();
        setDragPreview(null);
        setSnapGuide(null);
        onEnd(committed);
      },
    });
  }, [scroller]);

  const startClipMoveDrag = useCallback((clip: Clip, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    let moved = false;
    let curStart = clip.start;
    let curTrackId = clip.track;
    let altCopy = event.altKey;
    const ownerDoc = event.currentTarget.ownerDocument;
    begin(event, ({ x, y, dx, scrolled, alt }) => {
      const travelled = dx + scrolled;
      if (!moved && Math.abs(travelled) < 2) return;
      moved = true;
      altCopy = alt;
      const cur = view.current;
      const zoom = clampZoom(cur.pxPerFrame);
      const snapped = snapClipMove(Math.max(0, clip.start + travelled / zoom), clip.dur, {
        enabled: cur.snap, pxPerFrame: zoom, playheadFrame: cur.playheadFrame,
        clips: cur.timeline.clips, excludeClipIds: new Set([clip.id]), visibleRange: cur.visibleRange,
      });
      curStart = snapped.frame;
      const under = typeof ownerDoc.elementFromPoint === 'function' ? ownerDoc.elementFromPoint(x, y) : null;
      const candidateId = under?.closest?.('[data-track-id]')?.getAttribute('data-track-id');
      const candidate = candidateId ? cur.timeline.tracks.find((t) => t.id === candidateId) : undefined;
      const onNewLane = !candidate && Boolean(under?.closest?.('[data-new-track-lane]')) && canAddTrackFor(cur.timeline, clip);
      curTrackId = onNewLane ? NEW_TRACK_ID : canDropClipOnTrack(clip, candidate) ? candidate.id : clip.track;
      setDragPreview({ clipId: clip.id, start: curStart, dur: clip.dur, trackId: alt ? clip.track : curTrackId, altCopy: alt });
      setSnapGuide(snapped.guide);
    }, (committed) => {
      if (!committed || !moved) return;
      const cur = view.current;
      const ops = altCopy
        ? buildDuplicateOps({ timeline: cur.timeline, clipIds: [clip.id], targetStart: curStart, ripple: cur.ripple })
        : curTrackId === NEW_TRACK_ID
          ? buildMoveToNewTrackOps({ timeline: cur.timeline, clipId: clip.id, targetStart: curStart })
          : buildMoveOps({ timeline: cur.timeline, clipId: clip.id, targetStart: curStart, targetTrackId: curTrackId, ripple: cur.ripple });
      void dispatchOps(ops);
    });
  }, [begin, dispatchOps, view]);

  const startClipTrimDrag = useCallback((clip: Clip, edge: 'start' | 'end', event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const originEdge = edge === 'start' ? clip.start : clip.start + clip.dur;
    let moved = false;
    let curTarget = originEdge;
    begin(event, ({ dx, scrolled }) => {
      const travelled = dx + scrolled;
      if (!moved && Math.abs(travelled) < 1) return;
      moved = true;
      const cur = view.current;
      const zoom = clampZoom(cur.pxPerFrame);
      const snapped = snapFrame(Math.max(0, originEdge + travelled / zoom), {
        enabled: cur.snap, pxPerFrame: zoom, playheadFrame: cur.playheadFrame,
        clips: cur.timeline.clips, excludeClipIds: new Set([clip.id]), visibleRange: cur.visibleRange,
      });
      const fps = cur.timeline.settings.fps;
      curTarget = edge === 'start' ? clampStartTrimFrame(clip, snapped.frame, fps) : clampEndTrimFrame(clip, snapped.frame, fps);
      const nextStart = edge === 'start' ? curTarget : clip.start;
      const nextDur = edge === 'start' ? clip.start + clip.dur - curTarget : curTarget - clip.start;
      setDragPreview({ clipId: clip.id, start: nextStart, dur: nextDur, trackId: clip.track, trimEdge: edge });
      setSnapGuide(snapped.guide);
    }, (committed) => {
      if (!committed || !moved) return;
      const cur = view.current;
      void dispatchOps(buildTrimOps({ timeline: cur.timeline, clipId: clip.id, edge, targetFrame: curTarget, ripple: cur.ripple }));
    });
  }, [begin, dispatchOps, view]);

  return { dragPreview, snapGuide, startClipMoveDrag, startClipTrimDrag };
}
