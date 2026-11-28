import { framesToSec, msToFrames, type Clip, type Fps, type MotionClip, type SourceRef } from 'exec-video/model';
import { MOTION3D_EXT } from 'exec-video/scene3d';

export type Motion3DClip = MotionClip & { readonly source: SourceRef & { readonly ext: typeof MOTION3D_EXT } };

export function isMotion3DClip(clip: Clip): clip is Motion3DClip {
  return clip.type === 'motion' && clip.source.ext === MOTION3D_EXT;
}

export function canOpenComposition(clip: Clip): clip is MotionClip {
  if (clip.type !== 'motion') return false;
  if (clip.scene || isMotion3DClip(clip)) return true;
  // A fragment in the root wrapper (such as a watermark) is an overlay, not a nested source.
  return clip.sourcePath ? !clip.sourcePath.includes('#') : Boolean(clip.sourceGroupId);
}

/** Mirrors the host grouping rule for current and older imports. */
export function sameSourceGroup(clip: MotionClip, selected: MotionClip): boolean {
  if (clip.id === selected.id) return true;
  if (clip.source.hash !== selected.source.hash) return false;
  if (selected.sourceGroupId) return clip.sourceGroupId === selected.sourceGroupId;
  return Boolean(selected.sourcePath) && !clip.sourceGroupId && clip.sourcePath === selected.sourcePath;
}

export function sourceDurationFrames(clip: MotionClip, fps: Fps): number {
  if (clip.sourceDurationMs !== undefined) return Math.max(1, msToFrames(clip.sourceDurationMs, fps));
  // A draft from an older importer can lack an explicit duration.
  const placementEnd = (clip.inMs ?? 0) + framesToSec(clip.dur, fps) * 1000;
  const latestBeatEnd = clip.beats?.reduce((end, beat) => Math.max(end, beat.startMs + beat.durationMs), 0) ?? 0;
  return Math.max(1, msToFrames(Math.max(placementEnd, latestBeatEnd), fps));
}

export function sourceFrameForPlacement(clip: MotionClip, fps: Fps, localFrame = 0): number {
  return Math.min(sourceDurationFrames(clip, fps) - 1, msToFrames(clip.inMs ?? 0, fps) + localFrame);
}
