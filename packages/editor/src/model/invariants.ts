import { isValidTimelineId, SHA1_HEX_RE } from './ids.js';
import { isMotionScene } from './scene-validation.js';
import { storyboardViolations } from './storyboard.js';
import { isSupportedFps, timelineDurationFrames } from './time.js';
import type { Clip, MediaClip, MotionClip, SourceRef, Timeline, Track, TrackKind } from './types.js';

export type ViolationCode =
  | 'id'
  | 'limits'
  | 'layers'
  | 'range'
  | 'kind'
  | 'overlap'
  | 'storyboard'
  | 'src' | 'motion';

export interface Violation {
  code: ViolationCode;
  id?: string;
  message: string;
}

export interface ValidateOptions {
  blobBytes?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
}

export const MAX_TRACKS = 32;
export const MAX_CLIPS = 2000;
export const MAX_MOTION_CLIPS = 60;
export const MAX_AUDIO_CLIPS = 64;
export const MAX_VIDEO_OVERLAY_LAYERS = 4;
export const MAX_DURATION_SEC = 1800;
export const MAX_CAPTION_WORDS = 4000;
export const MAX_MOTION_SOURCE_BYTES = 128 * 1024;
export const MAX_TOTAL_MOTION_BYTES = 4 * 1024 * 1024;

const TRACK_KINDS: Record<string, true> = {
  video: true, overlay: true, motion: true, music: true, voice: true, sfx: true, caption: true,
};
const SOURCE_EXT_RE = /^[a-z0-9]{1,16}$/;
const FIT_MODES: Record<string, true> = { cover: true, contain: true };
const STILL_MOTIONS: Record<string, true> = {
  none: true, 'zoom-in': true, 'zoom-out': true, 'pan-left': true, 'pan-right': true,
};
const TRANSITION_KINDS: Record<string, true> = {
  dissolve: true, 'fade-black': true, 'wipe-left': true, 'wipe-right': true, 'slide-left': true, 'slide-right': true,
};
const CAPTION_STYLES: Record<string, true> = { pop: true, karaoke: true, lines: true, minimal: true };
const CAPTION_POSITIONS: Record<string, true> = { top: true, center: true, bottom: true };

function lookupBytes(
  ref: SourceRef | undefined,
  blobBytes?: ValidateOptions['blobBytes'],
): number | undefined {
  if (!ref) return undefined;
  if (typeof ref.bytes === 'number') return ref.bytes;
  if (!blobBytes) return undefined;
  if (blobBytes instanceof Map) return blobBytes.get(ref.hash);
  return (blobBytes as Readonly<Record<string, number>>)[ref.hash];
}

export function isValidSourceRef(ref: SourceRef | null | undefined): ref is SourceRef {
  return Boolean(
    ref &&
      typeof ref.hash === 'string' &&
      SHA1_HEX_RE.test(ref.hash) &&
      typeof ref.ext === 'string' &&
      SOURCE_EXT_RE.test(ref.ext),
  );
}

export function isClipKindAllowedOnTrack(clip: Clip, trackKind: TrackKind): boolean {
  if (trackKind === 'video' || trackKind === 'overlay') {
    return clip.type === 'media' && (clip.mediaKind === 'video' || clip.mediaKind === 'image');
  }
  if (trackKind === 'motion') return clip.type === 'motion';
  if (trackKind === 'music' || trackKind === 'voice' || trackKind === 'sfx') {
    return clip.type === 'media' && clip.mediaKind === 'audio';
  }
  return clip.type === 'caption';
}

export function isAudioBearingClip(clip: Clip): boolean {
  if (clip.type !== 'media') return false;
  if (clip.mediaKind === 'audio') return true;
  return clip.mediaKind === 'video' && !clip.muteSource && clip.src?.hasAudio === true;
}

function validateSettingsAndTracks(timeline: Timeline, out: Violation[]): Map<string, Track> {
  const { width, height, fps } = timeline.settings;
  if (
    !isSupportedFps(fps) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 240 ||
    width > 3840 ||
    height < 240 ||
    height > 3840 ||
    width % 2 !== 0 ||
    height % 2 !== 0
  ) {
    out.push({ code: 'range', message: 'Timeline dimensions must be even integers in 240..3840 at 24, 25, 30 or 60 fps.' });
  }
  if (timeline.tracks.length > MAX_TRACKS) {
    out.push({ code: 'limits', message: `Timeline may contain at most ${MAX_TRACKS} tracks.` });
  }
  let videoOverlayCount = 0;
  const seenIds = new Set<string>();
  const trackMap = new Map<string, Track>();
  for (const track of timeline.tracks) {
    if (!isValidTimelineId(track.id) || seenIds.has(track.id)) {
      out.push({ code: 'id', id: track.id, message: `Invalid or duplicate track id "${track.id}".` });
    } else {
      seenIds.add(track.id);
    }
    trackMap.set(track.id, track);
    if (!Object.hasOwn(TRACK_KINDS, track.kind)) {
      out.push({ code: 'kind', id: track.id, message: `Unsupported track kind "${String(track.kind)}".` });
    }
    if (track.kind === 'video' || track.kind === 'overlay') videoOverlayCount++;
    if (!Number.isFinite(track.gainDb) || track.gainDb < -60 || track.gainDb > 12 || !Number.isInteger(track.order) || track.order < 0) {
      out.push({ code: 'range', id: track.id, message: `Track "${track.id}" gainDb must be in -60..12.` });
    }
    if (track.duckDb !== undefined && (!Number.isFinite(track.duckDb) || track.duckDb < -60 || track.duckDb > 0)) {
      out.push({ code: 'range', id: track.id, message: `Track "${track.id}" duckDb must be in -60..0.` });
    }
  }
  if (videoOverlayCount > MAX_VIDEO_OVERLAY_LAYERS) {
    out.push({ code: 'layers', message: `At most ${MAX_VIDEO_OVERLAY_LAYERS} video or overlay tracks are allowed.` });
  }
  return trackMap;
}

function validateMediaClip(clip: MediaClip, out: Violation[]): void {
  const hasPending = typeof clip.pending === 'string' && clip.pending.length > 0;
  if (clip.src !== null) {
    if (!isValidSourceRef(clip.src)) {
      out.push({ code: 'src', id: clip.id, message: `Clip "${clip.id}" has an invalid media source.` });
    }
  } else if (!hasPending && clip.failed !== true) {
    out.push({ code: 'src', id: clip.id, message: `Media clip "${clip.id}" requires src or pending.` });
  }
  if (
    !Object.hasOwn(FIT_MODES, clip.fit) ||
    !Number.isInteger(clip.inMs) ||
    clip.inMs < 0 ||
    !Number.isFinite(clip.speed) ||
    clip.speed < 0.25 ||
    clip.speed > 4 ||
    !Number.isFinite(clip.gain) ||
    clip.gain < 0 ||
    clip.gain > 3.98 ||
    !Number.isInteger(clip.fadeInF) ||
    clip.fadeInF < 0 ||
    clip.fadeInF > clip.dur / 2 ||
    !Number.isInteger(clip.fadeOutF) ||
    clip.fadeOutF < 0 ||
    clip.fadeOutF > clip.dur / 2 ||
    (clip.transition !== undefined &&
      (!Object.hasOwn(TRANSITION_KINDS, clip.transition.kind) ||
        !Number.isInteger(clip.transition.frames) ||
        clip.transition.frames < 1 ||
        clip.transition.frames > clip.dur / 2)) ||
    (clip.stillMotion !== undefined &&
      (!Object.hasOwn(STILL_MOTIONS, clip.stillMotion) || (clip.stillMotion !== 'none' && clip.mediaKind !== 'image')))
  ) {
    out.push({ code: 'range', id: clip.id, message: `Media clip "${clip.id}" has out-of-range timing or audio parameters.` });
  }
}

function validateMotionClip(clip: MotionClip, options: ValidateOptions | undefined, out: Violation[]): number {
  if (!isValidSourceRef(clip.source)) {
    out.push({ code: 'src', id: clip.id, message: `Motion clip "${clip.id}" requires a valid source.` });
  }
  for (const asset of Object.values(clip.assets)) {
    if (!isValidSourceRef(asset)) {
      out.push({ code: 'src', id: clip.id, message: `Motion clip "${clip.id}" has an invalid asset reference.` });
    }
  }
  if (clip.scene !== undefined && !isMotionScene(clip.scene)) {
    out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" has invalid scene layers.` });
  }
  const declared = new Set(clip.paramDefs.map((d) => d.key));
  for (const key of Object.keys(clip.params)) {
    if (!declared.has(key)) {
      out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" param "${key}" is not declared in paramDefs.` });
    }
  }
  const size = lookupBytes(clip.source, options?.blobBytes) ?? 0;
  if (size > MAX_MOTION_SOURCE_BYTES) {
    out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" source exceeds 128 KiB.` });
  }
  return size;
}

function validateTrackOverlaps(byTrack: Map<string, Clip[]>, trackMap: Map<string, Track>, out: Violation[]): void {
  for (const [trackId, list] of byTrack) {
    const track = trackMap.get(trackId);
    if (!track) continue;
    const sorted = [...list].sort((a, b) => a.start - b.start || a.dur - b.dur || (a.id < b.id ? -1 : 1));
    for (let i = 0; i < sorted.length; i++) {
      const curr = sorted[i]!;
      const prev = i > 0 ? sorted[i - 1] : undefined;
      if (!prev) {
        if (curr.type === 'media' && curr.transition) {
          out.push({ code: 'overlap', id: curr.id, message: `Transition on "${curr.id}" requires a preceding clip.` });
        }
        continue;
      }
      if (i >= 2 && sorted[i - 2]!.start + sorted[i - 2]!.dur > curr.start) {
        out.push({ code: 'overlap', id: curr.id, message: `Clip "${curr.id}" overlaps more than one predecessor.` });
        continue;
      }
      const overlapF = prev.start + prev.dur - curr.start;
      if (track.kind === 'video' || track.kind === 'overlay') {
        const tr = curr.type === 'media' ? curr.transition : undefined;
        if (tr) {
          const maxTr = Math.min(prev.dur, curr.dur) / 2;
          if (overlapF !== tr.frames || tr.frames > maxTr) {
            out.push({ code: 'overlap', id: curr.id, message: `Clip "${curr.id}" must overlap its predecessor by transition.frames (${tr.frames}) within half the shorter clip.` });
          }
        } else if (overlapF > 0) {
          out.push({ code: 'overlap', id: curr.id, message: `Clip "${curr.id}" overlaps "${prev.id}".` });
        }
      } else if (track.kind === 'music' || track.kind === 'voice' || track.kind === 'sfx') {
        const maxFade = prev.type === 'media' && curr.type === 'media' ? Math.min(prev.fadeOutF, curr.fadeInF) : 0;
        if (overlapF > maxFade) {
          out.push({ code: 'overlap', id: curr.id, message: `Audio clip "${curr.id}" overlap (${overlapF}f) exceeds smaller fade (${maxFade}f).` });
        }
      } else if (overlapF > 0) {
        out.push({ code: 'overlap', id: curr.id, message: `Clip "${curr.id}" overlaps "${prev.id}".` });
      }
    }
  }
}

export function validate(timeline: Timeline, options?: ValidateOptions): Violation[] {
  const out: Violation[] = [];
  const trackMap = validateSettingsAndTracks(timeline, out);
  const usedIds = new Set(timeline.tracks.map((t) => t.id));
  if (timeline.clips.length > MAX_CLIPS) {
    out.push({ code: 'limits', message: `Timeline may contain at most ${MAX_CLIPS} clips.` });
  }
  let motionCount = 0;
  let audioCount = 0;
  let totalMotionBytes = 0;
  const byTrack = new Map<string, Clip[]>();

  for (const clip of timeline.clips) {
    if (!isValidTimelineId(clip.id) || usedIds.has(clip.id)) {
      out.push({ code: 'id', id: clip.id, message: `Invalid or duplicate clip id "${clip.id}".` });
    } else {
      usedIds.add(clip.id);
    }
    if (!Number.isInteger(clip.start) || clip.start < 0 || !Number.isInteger(clip.dur) || clip.dur < 1) {
      out.push({ code: 'range', id: clip.id, message: `Clip "${clip.id}" start must be >= 0 and dur >= 1.` });
    }
    const track = trackMap.get(clip.track);
    if (!track) {
      out.push({ code: 'id', id: clip.id, message: `Clip "${clip.id}" references unknown track "${clip.track}".` });
    } else {
      if (!isClipKindAllowedOnTrack(clip, track.kind)) {
        out.push({ code: 'kind', id: clip.id, message: `Clip "${clip.id}" cannot be placed on ${track.kind} track "${track.id}".` });
      }
      const list = byTrack.get(track.id) ?? [];
      list.push(clip);
      byTrack.set(track.id, list);
    }
    if (isAudioBearingClip(clip)) audioCount++;
    if (clip.type === 'media') validateMediaClip(clip, out);
    else if (clip.type === 'motion') {
      motionCount++;
      totalMotionBytes += validateMotionClip(clip, options, out);
    } else {
      if (clip.words.length > MAX_CAPTION_WORDS) {
        out.push({ code: 'limits', id: clip.id, message: `Caption clip "${clip.id}" exceeds ${MAX_CAPTION_WORDS} words.` });
      }
      if (
        !Object.hasOwn(CAPTION_STYLES, clip.style) ||
        !Object.hasOwn(CAPTION_POSITIONS, clip.position) ||
        !Number.isFinite(clip.scale) ||
        clip.scale <= 0 ||
        clip.scale > 4
      ) {
        out.push({ code: 'range', id: clip.id, message: `Caption clip "${clip.id}" scale or style is out of range.` });
      }
    }
  }
  if (motionCount > MAX_MOTION_CLIPS) out.push({ code: 'limits', message: `At most ${MAX_MOTION_CLIPS} motion clips are allowed.` });
  if (audioCount > MAX_AUDIO_CLIPS) out.push({ code: 'limits', message: `At most ${MAX_AUDIO_CLIPS} audio-bearing clips are allowed.` });
  if (totalMotionBytes > MAX_TOTAL_MOTION_BYTES) out.push({ code: 'motion', message: 'Total motion source exceeds 4 MiB.' });
  const maxFrames = MAX_DURATION_SEC * (isSupportedFps(timeline.settings.fps) ? timeline.settings.fps : 30);
  if (timelineDurationFrames(timeline.clips) > maxFrames) {
    out.push({ code: 'limits', message: `Project length exceeds ${MAX_DURATION_SEC} seconds.` });
  }
  validateTrackOverlaps(byTrack, trackMap, out);
  out.push(...storyboardViolations(timeline.storyboard));
  return out;
}
