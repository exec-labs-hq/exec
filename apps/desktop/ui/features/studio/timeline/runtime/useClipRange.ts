import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createTimelineId, type Clip, type Fps, type Timeline } from 'exec-video/model';
import { showErrorToast } from '../../../../components/toast.js';
import type { StudioTimelineEditResult, TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { buildClipRangeOps, supportsClipRange, type ClipRange } from '../model/clip-range.js';
import { findEditableClip } from '../model/ops-helpers.js';
import { recallTimelineState, rememberTimelineState } from '../model/timeline-state.js';
import { pxToFrame } from '../model/zoom.js';
import { createEdgeAutoScroll } from './edge-autoscroll.js';
import { attachOwnerPointerDrag } from './pointer-drag.js';

interface Marks {
  readonly clip: Clip;
  readonly fps: Fps;
  readonly from: number;
  readonly to: number;
}

export interface ClipRangeInteraction {
  readonly range: ClipRange | null;
  readonly start: (clip: Clip, event: ReactPointerEvent<HTMLElement>) => void;
}

interface RangeOptions {
  readonly projectId: string;
  readonly available: boolean;
  readonly timeline: Timeline;
  readonly selectedClipId: string | undefined;
  readonly pxPerFrame: number;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly dispatchOps: (ops: readonly TimelineEditOp[]) => Promise<StudioTimelineEditResult | null>;
}

export function useClipRange({ projectId, available, timeline, selectedClipId, pxPerFrame, scroller, dispatchOps }: RangeOptions) {
  const [enabled, setEnabled] = useState(() => recallTimelineState(projectId)?.rangeTool ?? false);
  const [marks, setMarks] = useState<Marks | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<(() => void) | null>(null);
  const active = available && enabled;

  const clear = useCallback(() => {
    drag.current?.();
    setMarks(null);
  }, []);

  useEffect(() => {
    setEnabled(recallTimelineState(projectId)?.rangeTool ?? false);
    clear();
    return () => { drag.current?.(); };
  }, [projectId, clear]);

  useEffect(() => { if (!available) clear(); }, [available, clear]);

  useEffect(() => () => { drag.current?.(); }, [pxPerFrame]);

  const currentClip = marks && findEditableClip(timeline, marks.clip.id)?.clip;
  const validMarks = marks && currentClip && currentClip.id === selectedClipId && supportsClipRange(currentClip) && marks.fps === timeline.settings.fps
    && currentClip.start === marks.clip.start && currentClip.dur === marks.clip.dur && currentClip.track === marks.clip.track;
  useEffect(() => { if (marks && !validMarks) clear(); }, [marks, validMarks, clear]);
  const range: ClipRange | null = active && validMarks && marks.from !== marks.to
    ? { clipId: marks.clip.id, start: Math.min(marks.from, marks.to), end: Math.max(marks.from, marks.to) }
    : null;
  const ready = range !== null && !dragging;

  const start: ClipRangeInteraction['start'] = (clip, event) => {
    if (!active || !supportsClipRange(clip) || !findEditableClip(timeline, clip.id)) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    clear();
    const left = event.currentTarget.getBoundingClientRect().left;
    const scrollStart = scroller.current?.scrollLeft ?? 0;
    const frameAt = (x: number) => clip.start + pxToFrame(x - left + (scroller.current?.scrollLeft ?? 0) - scrollStart, pxPerFrame, clip.dur);
    const from = frameAt(event.clientX);
    let x = event.clientX;
    const update = () => setMarks({ clip, fps: timeline.settings.fps, from, to: frameAt(x) });
    const doc = event.currentTarget.ownerDocument;
    const edge = doc.defaultView && createEdgeAutoScroll(doc.defaultView, () => scroller.current, update);
    setDragging(true);
    update();
    drag.current = attachOwnerPointerDrag(doc, {
      pointerId: event.pointerId,
      onMove: (move) => { x = move.clientX; update(); edge?.update(x, move.clientY); },
      onEnd: (commit, end) => {
        drag.current = null;
        edge?.stop();
        setDragging(false);
        if (commit && end) { x = end.clientX; update(); }
        if (!commit) setMarks(null);
      },
    });
  };

  const mark = (id: string, frame: number, edge: 'start' | 'end') => {
    const clip = findEditableClip(timeline, id)?.clip;
    if (!active || dragging || !clip || !supportsClipRange(clip)) return;
    const end = clip.start + clip.dur;
    // A playhead off the clip must not be clamped onto its edge: that would silently select the whole clip.
    if (!Number.isFinite(frame) || frame < clip.start || frame > end) {
      showErrorToast('Move the playhead onto the selected clip to mark a range.', 'timeline:range-mark');
      return;
    }
    const boundary = frame;
    const previous = range?.clipId === id ? range : null;
    setMarks({ clip, fps: timeline.settings.fps,
      from: edge === 'start' ? boundary : previous?.start ?? clip.start,
      to: edge === 'end' ? boundary : previous?.end ?? end });
  };

  const apply = async (action: 'split' | 'remove', ripple = false) => {
    if (!ready || !range) return;
    const ops = buildClipRangeOps(timeline, range, action, createTimelineId(), ripple);
    if (!ops.length) return;
    clear();
    const result = await dispatchOps(ops);
    if (result && 'error' in result) showErrorToast("Couldn't edit the range. Check the track and try again.", 'timeline:range');
  };

  const setToolEnabled = (value: boolean) => {
    rememberTimelineState(projectId, { rangeTool: value });
    setEnabled(value);
  };

  return {
    tool: active ? { range, start } : undefined,
    active, range, ready,
    canSplit: Boolean(ready && currentClip && (range.start !== currentClip.start || range.end !== currentClip.start + currentClip.dur)),
    toggle: () => { clear(); setToolEnabled(!enabled); },
    cancel: () => { if (marks || dragging) clear(); else setToolEnabled(false); },
    clear, mark, apply,
  };
}
