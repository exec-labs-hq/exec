import { computeImageHash } from '@exec-studio/scene-graph/images';
import { msToFrames, type Fps, type MediaClip, type MotionClip, type Timeline, type Track } from 'exec-video/model';
import { SCENE3D_TICKS, validateScene3D, type Scene3D, type Scene3DAudioBinding, type Scene3DMaterial } from 'exec-video/scene3d';

const UTF8_ENCODER = new TextEncoder();

export const MATERIAL_PRESETS: readonly Scene3DMaterial['preset'][] = ['standard', 'matte', 'glossy', 'metallic', 'glass', 'unlit'];

export interface TimelineAudioPlacement {
  readonly clipId: string;
  readonly label: string;
  readonly trackKind: Track['kind'];
}

export function parseScene3DFragment(raw: string | undefined): Scene3D | null {
  if (!raw || raw.trim().length === 0) return null;
  try {
    const validated = validateScene3D(JSON.parse(raw));
    return validated.ok ? validated.scene : null;
  } catch {
    return null;
  }
}

export function listTimelineAudioPlacements(timeline: Timeline): TimelineAudioPlacement[] {
  const trackMap = new Map(timeline.tracks.map((track) => [track.id, track]));
  const audioClips = timeline.clips.filter(
    (clip): clip is MediaClip => clip.type === 'media' && clip.mediaKind === 'audio' && clip.src !== null && !clip.failed,
  );
  audioClips.sort((a, b) => {
    const [ta, tb] = [trackMap.get(a.track), trackMap.get(b.track)];
    const musicRank = Number(tb?.kind === 'music') - Number(ta?.kind === 'music');
    return musicRank !== 0 ? musicRank : (ta?.order ?? 0) - (tb?.order ?? 0) || a.start - b.start;
  });
  return audioClips.map((clip) => {
    const track = trackMap.get(clip.track);
    const trackLabel = track?.name ?? 'Audio';
    const base = clip.name?.trim() || trackLabel;
    return { clipId: clip.id, label: base === trackLabel ? base : `${base} (${trackLabel})`, trackKind: track?.kind ?? 'music' };
  });
}

export function isScene3DAudioMissing(timeline: Timeline, binding: Scene3DAudioBinding | null | undefined): boolean {
  if (!binding) return false;
  const linked = timeline.clips.find((clip): clip is MediaClip => clip.id === binding.clipId && clip.type === 'media');
  return !(
    linked && linked.src !== null && !linked.failed
    && (linked.mediaKind === 'audio' || (linked.mediaKind === 'video' && !linked.muteSource && linked.src.hasAudio === true))
  );
}

export function buildScene3DAudioBinding(scene: Scene3D, clipId: string): Scene3DAudioBinding | null {
  if (!clipId) return null;
  if (scene.audioBinding) return { ...scene.audioBinding, clipId };
  const firstNode = scene.nodes[0];
  return firstNode
    ? { clipId, mode: 'amplitude', required: false, analyzerVersion: 'peaks-v1', smoothingFrames: 2, gain: 1, targetKind: 'node', targetId: firstNode.id, property: 'scaleUniform', min: 1, max: 1.2 }
    : { clipId, mode: 'amplitude', required: false, analyzerVersion: 'peaks-v1', smoothingFrames: 2, gain: 1, targetKind: 'camera', targetId: 'camera', property: 'fovDelta', min: 0, max: 6 };
}

export function tickToFrame(tick: number, durationMs: number, fps: Fps): number {
  const maxFrame = Math.max(0, Math.max(1, msToFrames(durationMs, fps)) - 1);
  if (maxFrame === 0 || !Number.isFinite(tick)) return 0;
  return Math.round((Math.min(SCENE3D_TICKS, Math.max(0, tick)) / SCENE3D_TICKS) * maxFrame);
}

export function frameToTick(frame: number, durationMs: number, fps: Fps): number {
  const maxFrame = Math.max(0, Math.max(1, msToFrames(durationMs, fps)) - 1);
  if (maxFrame === 0 || !Number.isFinite(frame)) return 0;
  return Math.round((Math.min(maxFrame, Math.max(0, frame)) / maxFrame) * SCENE3D_TICKS);
}

export function computeUiMotionVersion(clip: MotionClip): string {
  const state = JSON.stringify([
    clip.track, clip.revision, clip.source.hash, clip.scene?.revision ?? 0, clip.params, clip.paramDefs, clip.assets,
    clip.start, clip.dur, clip.inMs ?? 0, clip.sourceDurationMs, clip.sourceGroupId, clip.sourcePath, clip.beats,
  ]);
  return `mv1:${computeImageHash(UTF8_ENCODER.encode(state)).slice(0, 16)}`;
}
