import type { CaptionClip, Clip, MotionClip, Track } from '../model/types.js';

export const MOTION_SPAN_MERGE_GAP_FRAMES = 30;

export interface MotionSpanJob {
  index: number;
  startF: number;
  endF: number;
  opaque: boolean;
  clipIds: string[];
  zOrder?: number;
}

type OverlaySourceClip = MotionClip | CaptionClip;

interface MutableSpanGroup {
  zBand: number;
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

function resolveTrackZBands(tracks?: readonly Track[]): {
  bandByTrackId: Map<string, number>;
  visualLayerCount: number;
} {
  const bandByTrackId = new Map<string, number>();
  if (!tracks) return { bandByTrackId, visualLayerCount: 0 };
  const sorted = [...tracks].sort(
    (a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  let visualBefore = 0;
  for (const track of sorted) {
    bandByTrackId.set(track.id, visualBefore);
    if (track.kind === 'video' || track.kind === 'overlay') {
      visualBefore += 1;
    }
  }
  return { bandByTrackId, visualLayerCount: visualBefore };
}

export function buildMotionSpans(
  clips: readonly Clip[],
  mergeGapFrames = MOTION_SPAN_MERGE_GAP_FRAMES,
  tracks?: readonly Track[],
): MotionSpanJob[] {
  const overlayClips = clips
    .filter((clip): clip is OverlaySourceClip => clip.type === 'motion' || clip.type === 'caption')
    .sort((a, b) => a.start - b.start || a.dur - b.dur || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  if (overlayClips.length === 0) return [];

  const { bandByTrackId, visualLayerCount } = resolveTrackZBands(tracks);
  const byBand = new Map<number, OverlaySourceClip[]>();
  for (const clip of overlayClips) {
    const zBand = tracks ? (bandByTrackId.get(clip.track) ?? visualLayerCount) : visualLayerCount;
    const list = byBand.get(zBand);
    if (list) list.push(clip);
    else byBand.set(zBand, [clip]);
  }

  const groups: MutableSpanGroup[] = [];
  for (const zBand of [...byBand.keys()].sort((a, b) => a - b)) {
    const bandGroups: MutableSpanGroup[] = [];
    for (const clip of byBand.get(zBand)!) {
      const clipEnd = clip.start + clip.dur;
      const current = bandGroups[bandGroups.length - 1];
      if (!current || clip.start - current.endF > mergeGapFrames) {
        bandGroups.push({ zBand, startF: clip.start, endF: clipEnd, members: [clip] });
      } else {
        if (clipEnd > current.endF) current.endF = clipEnd;
        current.members.push(clip);
      }
    }
    groups.push(...bandGroups);
  }

  return groups.map((group, index) => ({
    index,
    startF: group.startF,
    endF: group.endF,
    opaque: isOpaqueFullFrameSpan(group.startF, group.endF, group.members),
    clipIds: group.members.map((member) => member.id),
    ...(group.zBand < visualLayerCount ? { zOrder: group.zBand } : {}),
  }));
}
