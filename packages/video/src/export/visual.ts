import type { TimelinePlan } from '../model/plan.js';
import type { MediaClip, SourceRef, StillMotion, TransitionKind } from '../model/types.js';

export type ActiveStillMotion = Exclude<StillMotion, 'none'>;

export interface VisualTransitionIn {
  kind: TransitionKind;
  frames: number;
}

export interface VisualItem {
  id: string;
  track: number;
  kind: 'video' | 'image';
  path: string;
  startF: number;
  durF: number;
  inMs: number;
  speed: number;
  fit: 'cover' | 'contain';
  stillMotion?: ActiveStillMotion;
  transitionIn?: VisualTransitionIn;
}

export type ResolveSourcePath = (source: SourceRef) => string;

export function defaultResolveSourcePath(source: SourceRef): string {
  return `${source.hash}.${source.ext}`;
}

export function buildVisualItems(
  plan: Pick<TimelinePlan, 'tracks' | 'clips'>,
  resolvePath: ResolveSourcePath = defaultResolveSourcePath,
  onSource?: (source: SourceRef) => void,
): VisualItem[] {
  const orderedTracks = [...plan.tracks].sort(
    (a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const visualTracks = orderedTracks.filter(
    (track) => track.kind === 'video' || track.kind === 'overlay',
  );

  const clipsByTrack = new Map<string, MediaClip[]>();
  for (const clip of plan.clips) {
    if (clip.type !== 'media') continue;
    if (clip.mediaKind !== 'video' && clip.mediaKind !== 'image') continue;
    const list = clipsByTrack.get(clip.track) ?? [];
    list.push(clip);
    clipsByTrack.set(clip.track, list);
  }

  const out: VisualItem[] = [];
  for (let visualTrackIndex = 0; visualTrackIndex < visualTracks.length; visualTrackIndex++) {
    const track = visualTracks[visualTrackIndex]!;
    const trackClips = [...(clipsByTrack.get(track.id) ?? [])].sort(
      (a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    let prevEmitted: MediaClip | undefined;

    for (const clip of trackClips) {
      if (clip.src === null) continue;
      onSource?.(clip.src);

      const item: VisualItem = {
        id: clip.id,
        track: visualTrackIndex,
        kind: clip.mediaKind === 'image' ? 'image' : 'video',
        path: resolvePath(clip.src),
        startF: clip.start,
        durF: clip.dur,
        inMs: clip.inMs,
        speed: clip.speed,
        fit: clip.fit,
      };

      if (clip.mediaKind === 'image' && clip.stillMotion && clip.stillMotion !== 'none') {
        item.stillMotion = clip.stillMotion;
      }
      if (
        clip.transition &&
        prevEmitted !== undefined &&
        prevEmitted.start + prevEmitted.dur > clip.start
      ) {
        item.transitionIn = {
          kind: clip.transition.kind,
          frames: clip.transition.frames,
        };
      }

      out.push(item);
      prevEmitted = clip;
    }
  }

  return out;
}
