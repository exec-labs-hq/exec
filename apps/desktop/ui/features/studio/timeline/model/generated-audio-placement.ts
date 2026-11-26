import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip, Timeline } from 'exec-video/model';
import type { GeneratedAudioKind, ImportedGeneratedAudio } from '../../../../platform/tauri/studio/generated-audio.js';
import type { StudioAudioRequest } from '../../../../platform/tauri/studio/generation.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { assetDurationFrames, nextUniqueTrackId } from './asset-items.js';

export const GENERATED_AUDIO_LABEL: Readonly<Record<GeneratedAudioKind, string>> = {
  music: 'Music', voice: 'Voiceover', sfx: 'Sound effect',
};

/** Reuses the first unlocked track of the correct kind, appending without overwriting clips. */
export function placeGeneratedAudio(
  timeline: Timeline,
  kind: GeneratedAudioKind,
  asset: ImportedGeneratedAudio,
): TimelineEditOp[] {
  const name = GENERATED_AUDIO_LABEL[kind];
  const existing = timeline.tracks.find((track) => track.kind === kind && !track.locked);
  const track = existing?.id ?? nextUniqueTrackId(timeline.tracks, `t_${kind}`);
  const start = timeline.clips.reduce((end, clip) => clip.track === track ? Math.max(end, clip.start + clip.dur) : end, 0);
  return [
    ...existing ? [] : [{ op: 'track_add' as const, id: track, kind, name }],
    { op: 'place', track, start, clip: {
      type: 'media', mediaKind: 'audio', name,
      dur: assetDurationFrames({ mediaKind: 'audio', durationMs: asset.durationMs }, timeline.settings.fps),
      src: asset,
    } },
  ];
}

export type FailedAudioRetryPlan =
  | { readonly retryOf: string }
  | { readonly request: StudioAudioRequest; readonly cleanupClipId: string };

export function resolveFailedAudioRetry(
  project: ProjectDoc | null | undefined,
  timeline: Timeline,
  clip: Clip,
): FailedAudioRetryPlan | null {
  if (clip.type !== 'media' || clip.mediaKind !== 'audio' || !clip.failed) return null;
  const track = timeline.tracks.find((item) => item.id === clip.track);
  if (track?.locked) return null;
  let fallbackReq: StudioAudioRequest | undefined;
  if (project?.generations) {
    const retriedIds = new Set<string>();
    for (const record of project.generations.values()) {
      const ref = record.get('retryOf');
      if (typeof ref === 'string') retriedIds.add(ref);
    }
    let unretriedId: string | undefined;
    for (const [genId, record] of project.generations.entries()) {
      const placement = record.get('placement') as { clip?: string } | undefined;
      if (placement?.clip !== clip.id || record.get('state') !== 'failed') continue;
      const req = record.get('request') as StudioAudioRequest | undefined;
      if (req && typeof req === 'object') fallbackReq = req;
      if (!retriedIds.has(genId) && req && typeof req === 'object' && req.place) unretriedId = genId;
    }
    if (unretriedId) return { retryOf: unretriedId };
  }
  const kind: GeneratedAudioKind =
    fallbackReq?.kind ?? (track?.kind === 'voice' || track?.kind === 'sfx' ? track.kind : 'music');
  const label = (clip.name ?? '').trim() || GENERATED_AUDIO_LABEL[kind];
  const request: StudioAudioRequest = fallbackReq
    ? { ...fallbackReq, place: { track: clip.track, start: clip.start } }
    : kind === 'voice'
      ? { kind, text: label, place: { track: clip.track, start: clip.start } }
      : { kind, prompt: label, place: { track: clip.track, start: clip.start } };
  return { request, cleanupClipId: clip.id };
}
