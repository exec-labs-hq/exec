import type { CaptionClip, Clip, MotionClip } from '../model/types.js';

export const MOTION_SPAN_MERGE_GAP_FRAMES = 30;

export interface MotionSpanJob {
  index: number;
  startF: number;
  endF: number;
  opaque: boolean;
  clipIds: string[];
}

type OverlaySourceClip = MotionClip | CaptionClip;

interface MutableSpanGroup {
  startF: number;
  endF: number;
  members: OverlaySourceClip[];
}

function isOpaqueFullFrameSpan(
  startF: number,
  endF: number,
  members: readonly OverlaySourceClip[],
): boolean {
  if (endF <= startF) return false;
  const fullClips = members
    .filter((clip): clip is MotionClip => clip.type === 'motion' && clip.scope === 'full')
    .sort((a, b) => a.start - b.start || b.start + b.dur - (a.start + a.dur));

  if (fullClips.length === 0) return false;

  let coveredUntil = startF;
  for (const clip of fullClips) {
    if (clip.start > coveredUntil) {
      return false;
    }
    const clipEnd = clip.start + clip.dur;
    if (clipEnd > coveredUntil) {
      coveredUntil = clipEnd;
    }
    if (coveredUntil >= endF) {
      return true;
    }
  }
  return coveredUntil >= endF;
}

export function buildMotionSpans(
  clips: readonly Clip[],
  mergeGapFrames = MOTION_SPAN_MERGE_GAP_FRAMES,
): MotionSpanJob[] {
  const overlayClips = clips
    .filter((clip): clip is OverlaySourceClip => clip.type === 'motion' || clip.type === 'caption')
    .sort((a, b) => a.start - b.start || a.dur - b.dur || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  if (overlayClips.length === 0) return [];

  const groups: MutableSpanGroup[] = [];
  for (const clip of overlayClips) {
    const clipEnd = clip.start + clip.dur;
    const current = groups[groups.length - 1];
    if (!current || clip.start - current.endF > mergeGapFrames) {
      groups.push({
        startF: clip.start,
        endF: clipEnd,
        members: [clip],
      });
    } else {
      if (clipEnd > current.endF) {
        current.endF = clipEnd;
      }
      current.members.push(clip);
    }
  }

  return groups.map((group, index) => ({
    index,
    startF: group.startF,
    endF: group.endF,
    opaque: isOpaqueFullFrameSpan(group.startF, group.endF, group.members),
    clipIds: group.members.map((member) => member.id),
  }));
}
