import { MAX_TRACKS, MAX_VIDEO_OVERLAY_LAYERS, type Clip, type Timeline, type TrackKind } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { nextUniqueTrackId } from './asset-items.js';
import { findEditableClip } from './ops-helpers.js';

/** Stands in for the track a clip would get when it is dropped on the empty lane under the last one. */
export const NEW_TRACK_ID = '__new_track__';

const KIND_BY_CLIP = (clip: Clip): TrackKind => {
  if (clip.type === 'motion') return 'motion';
  if (clip.type === 'caption') return 'caption';
  return clip.mediaKind === 'audio' ? 'music' : 'video';
};

/** Whether the timeline can take one more lane for this clip: the track limits hold. */
export function canAddTrackFor(timeline: Timeline, clip: Clip): boolean {
  return canAddTrackKind(timeline.tracks, KIND_BY_CLIP(clip));
}

export function canAddTrackKind(tracks: readonly Timeline['tracks'][number][], kind: TrackKind): boolean {
  if (tracks.length >= MAX_TRACKS) return false;
  if (kind !== 'video' && kind !== 'overlay') return true;
  return tracks.filter((t) => t.kind === 'video' || t.kind === 'overlay').length < MAX_VIDEO_OVERLAY_LAYERS;
}

/** One batch: a new bottom track of the clip's kind, then the clip moved onto it. Empty when it cannot be done. */
export function buildMoveToNewTrackOps(args: { readonly timeline: Timeline; readonly clipId: string; readonly targetStart: number }): TimelineEditOp[] {
  const found = findEditableClip(args.timeline, args.clipId);
  if (!found || !canAddTrackFor(args.timeline, found.clip)) return [];
  const kind = KIND_BY_CLIP(found.clip);
  const id = nextUniqueTrackId(args.timeline.tracks, `t_${kind}`);
  return [
    { op: 'track_add', id, kind },
    { op: 'move', id: found.clip.id, start: Math.max(0, Math.round(args.targetStart)), track: id },
  ];
}
