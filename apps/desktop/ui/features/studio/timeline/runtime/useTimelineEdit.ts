import { useCallback, useRef, type RefObject } from 'react';
import type { Timeline, Track, TrackKind, TransitionKind } from 'exec-video/model';
import { showErrorToast } from '../../../../components/toast.js';
import { editTimeline } from '../../api/timeline-edit.js';
import type { StudioTimelineEditResult, TimelineEditOp, TimelineSourceRef } from '../../../../platform/tauri/studio/timeline.js';
import {
  buildDuplicateOps,
  buildRemoveOps,
  buildReplaceSourceOps,
  buildSplitOps,
  buildTransitionOps,
  buildTrimOps,
} from '../model/ops-builders.js';
import { canCutClipAtFrame, findEditableClip } from '../model/ops-helpers.js';
import type { VisibleFrameRange } from '../model/visible-range.js';
import { useClipDrags } from './useClipDrags.js';
import { canAddTrackKind } from '../model/move-to-new-track.js';

export type { ClipDragPreview } from './useClipDrags.js';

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
  /** The lanes' scroll box, so a drag can scroll it and follow it. */
  readonly scroller?: RefObject<HTMLElement | null>;
}

export function useTimelineEdit(options: UseTimelineEditOptions) {
  const latest = useRef(options);
  latest.current = options;
  const noScroller = useRef<HTMLElement | null>(null);

  const dispatchOps = useCallback(
    async (ops: readonly TimelineEditOp[]): Promise<StudioTimelineEditResult | null> => {
      if (ops.length === 0) return null;
      const { projectId, clientId } = latest.current;
      try {
        return await editTimeline({ project_id: projectId, client_id: clientId, ops });
      } catch {
        showErrorToast("Couldn't update the timeline. Try again.", 'timeline:edit');
        return null;
      }
    },
    [],
  );

  const { dragPreview, snapGuide, startClipMoveDrag, startClipTrimDrag } = useClipDrags({ view: latest, scroller: options.scroller ?? noScroller, dispatchOps });

  const splitAtPlayhead = useCallback(() => dispatchOps(buildSplitOps({ timeline: latest.current.timeline, playheadFrame: latest.current.playheadFrame, selection: latest.current.selection })), [dispatchOps]);
  const cutClipAtFrame = useCallback(async (clipId: string, frame: number, action: 'split' | 'start' | 'end') => {
    const { timeline, ripple } = latest.current;
    const found = findEditableClip(timeline, clipId);
    if (!found || !canCutClipAtFrame(found.clip, frame)) return;
    const ops = action === 'split' ? [{ op: 'split' as const, id: clipId, at: frame }]
      : found.clip.type === 'media' ? buildTrimOps({ timeline, clipId, edge: action, targetFrame: frame, ripple }) : [];
    const result = await dispatchOps(ops);
    if (result && 'error' in result) showErrorToast("Couldn't cut the clip. Check that the track is unlocked and try again.", 'timeline:cut');
  }, [dispatchOps]);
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
  const addTrack = useCallback(async (kind: TrackKind, label: string) => {
    const { tracks } = latest.current.timeline;
    if (!canAddTrackKind(tracks, kind)) return;
    const names = new Set(tracks.map(({ name }) => name.toLowerCase()));
    let name = label;
    for (let number = 2; names.has(name.toLowerCase()); number++) name = `${label} ${number}`;
    const result = await dispatchOps([{ op: 'track_add', kind, name }]);
    if (result && 'error' in result) showErrorToast("Couldn't add the track. Check the track limits.", 'timeline:track');
  }, [dispatchOps]);
  const removeTrack = useCallback(async (id: string) => {
    const { tracks, clips } = latest.current.timeline;
    const track = tracks.find((track) => track.id === id);
    if (!track || track.locked || clips.some((clip) => clip.track === id)) return;
    const result = await dispatchOps([{ op: 'track_remove', id }]);
    if (result && 'error' in result) showErrorToast("Couldn't delete the track. Make sure it's empty and unlocked.", 'timeline:track');
  }, [dispatchOps]);

  return {
    dragPreview, snapGuide, dispatchOps, startClipMoveDrag, startClipTrimDrag,
    splitAtPlayhead, cutClipAtFrame, deleteSelected, duplicateSelected, addTransition, replaceClipSource,
    toggleTrackMute, toggleTrackLock, toggleTrackDuck, setTrackGain, addTrack, removeTrack,
  };
}
