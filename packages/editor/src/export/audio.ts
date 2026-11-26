import {
  buildAudioMixPlanStub,
  type AudioMixPlan,
  type VolumePoint,
} from '../compile/index.js';
import type { Violation, ViolationCode } from '../model/invariants.js';
import type { TimelinePlan } from '../model/plan.js';
import { msToFrames } from '../model/time.js';
import type { MediaClip, SourceRef } from '../model/types.js';
import { defaultResolveSourcePath, type ResolveSourcePath } from './visual.js';

export const MAX_EXPORT_AUDIO_CLIPS = 64;

export type ExportPlanErrorCode = 'limit' | ViolationCode;

export class ExportPlanError extends Error {
  readonly code: ExportPlanErrorCode;
  readonly id?: string;
  readonly violations: readonly Violation[];

  constructor(
    code: ExportPlanErrorCode,
    message: string,
    violations: readonly Violation[] = [],
    id?: string,
  ) {
    super(message);
    this.name = 'ExportPlanError';
    this.code = code;
    this.id = id;
    this.violations = violations;
  }
}

export interface AudioItem {
  id: string;
  path: string;
  startF: number;
  durF: number;
  inMs: number;
  speed: number;
  points: VolumePoint[];
}

export interface BuildAudioItemsOptions {
  audioMix?: AudioMixPlan;
  resolvePath?: ResolveSourcePath;
  onSource?: (source: SourceRef) => void;
}

export function countAudibleTimelineClips(plan: Pick<TimelinePlan, 'clips' | 'media'>): number {
  let count = 0;
  for (const clip of plan.clips) {
    if (clip.type !== 'media' || clip.src === null) continue;
    const mediaInfo = plan.media[clip.src.hash];
    const audible =
      clip.mediaKind === 'audio' ||
      (clip.mediaKind === 'video' &&
        !clip.muteSource &&
        (clip.src.hasAudio === true || mediaInfo?.hasAudio === true));
    if (audible) count++;
  }
  return count;
}

export function buildAudioItems(
  plan: TimelinePlan,
  options: BuildAudioItemsOptions = {},
): AudioItem[] {
  if (countAudibleTimelineClips(plan) > MAX_EXPORT_AUDIO_CLIPS) {
    throw new ExportPlanError(
      'limit',
      `Export supports at most ${MAX_EXPORT_AUDIO_CLIPS} audio clips.`,
    );
  }

  const mixPlan = options.audioMix ?? buildAudioMixPlanStub(plan).audio;
  if (mixPlan.clips.length > MAX_EXPORT_AUDIO_CLIPS) {
    throw new ExportPlanError(
      'limit',
      `Export supports at most ${MAX_EXPORT_AUDIO_CLIPS} audio clips.`,
    );
  }

  const resolvePath = options.resolvePath ?? defaultResolveSourcePath;
  const clipById = new Map<string, MediaClip>();
  for (const clip of plan.clips) {
    if (clip.type === 'media') {
      clipById.set(clip.id, clip);
    }
  }

  const { fps } = plan.settings;
  return mixPlan.clips.map((mixClip) => {
    const mediaClip = clipById.get(mixClip.id);
    const srcRef: SourceRef = mediaClip?.src ?? {
      hash: mixClip.hash,
      ext: mixClip.ext,
      hasAudio: true,
    };
    options.onSource?.(srcRef);

    const startF = mediaClip ? mediaClip.start : msToFrames(mixClip.startMs, fps);
    const durF = mediaClip ? mediaClip.dur : msToFrames(mixClip.durMs, fps);
    return {
      id: mixClip.id,
      path: resolvePath(srcRef),
      startF,
      durF,
      inMs: mixClip.inMs,
      speed: mixClip.speed,
      points: mixClip.envelope.map((pt) => ({ tMs: pt.tMs, v: pt.v })),
    };
  });
}
