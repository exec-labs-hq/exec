import type { Clip, Timeline } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { findEditableClip } from './ops-helpers.js';

export interface ClipRange {
  readonly clipId: string;
  readonly start: number;
  readonly end: number;
}

export function supportsClipRange(clip: Clip): boolean {
  return !clip.pending && !clip.failed && clip.type !== 'motion';
}

export function buildClipRangeOps(timeline: Timeline, range: ClipRange, action: 'split' | 'remove', rangeId: string, ripple: boolean): TimelineEditOp[] {
  const { clipId, start, end } = range;
  const clip = findEditableClip(timeline, clipId)?.clip;
  if (!clip || !supportsClipRange(clip) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start < clip.start || end > clip.start + clip.dur || start >= end) return [];

  const ops: TimelineEditOp[] = [];
  // Split the end first so the suffix uses the original source offset, rounded only once.
  if (end < clip.start + clip.dur) ops.push({ op: 'split', id: clipId, at: end });
  if (start > clip.start) ops.push({ op: 'split', id: clipId, at: start, right_id: rangeId });
  if (action === 'remove') ops.push({ op: 'remove', id: start > clip.start ? rangeId : clipId, ...(ripple ? { ripple: true } : {}) });
  return ops;
}
