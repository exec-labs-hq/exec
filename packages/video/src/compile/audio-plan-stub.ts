import type { TimelinePlan } from '../model/plan.js';
import { framesToMs } from '../model/time.js';
import type { Fps, MediaClip, Track } from '../model/types.js';
import { round6 } from './brand.js';

export interface VolumePoint {
  tMs: number;
  v: number;
}

export interface AudioMixClip {
  id: string;
  hash: string;
  ext: string;
  startMs: number;
  inMs: number;
  durMs: number;
  speed: number;
  envelope: VolumePoint[];
}

export interface AudioMixPlan {
  clips: AudioMixClip[];
  sampleRate: 48000;
}

export interface AutomationPoint {
  t: number;
  v: number;
}

export interface VolumeAutomationPayload {
  version: 1;
  lanes: [{ target: 'volume'; points: AutomationPoint[] }];
}

export const MAX_AUTOMATION_POINTS = 512;
const MAX_LINEAR_GAIN = 3.98;

export function dbToLinear(db: number): number {
  if (!Number.isFinite(db)) return 1;
  return Math.pow(10, db / 20);
}

export function clampLinearGain(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return round6(Math.min(MAX_LINEAR_GAIN, value));
}

export function capVolumePoints(
  points: readonly VolumePoint[],
  maxPoints = MAX_AUTOMATION_POINTS,
): VolumePoint[] {
  if (points.length <= maxPoints) return [...points];
  if (maxPoints <= 1) return points.length > 0 ? [points[0]!] : [];
  const out: VolumePoint[] = [points[0]!];
  const interiorCount = maxPoints - 2;
  for (let i = 1; i <= interiorCount; i++) {
    const idx = Math.round((i * (points.length - 1)) / (maxPoints - 1));
    out.push(points[idx]!);
  }
  out.push(points[points.length - 1]!);
  return out;
}

function interpolateAtMs(points: readonly VolumePoint[], tMs: number): number {
  if (points.length === 0) return 0;
  if (tMs <= points[0]!.tMs) return points[0]!.v;
  const last = points[points.length - 1]!;
  if (tMs >= last.tMs) return last.v;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (tMs >= a.tMs && tMs <= b.tMs) {
      const span = b.tMs - a.tMs;
      if (span <= 0) return b.v;
      return clampLinearGain(a.v + ((b.v - a.v) * (tMs - a.tMs)) / span);
    }
  }
  return last.v;
}

export function buildFullClipEnvelope(
  clip: MediaClip,
  track: Track | undefined,
  fps: Fps,
): VolumePoint[] {
  const durMs = framesToMs(clip.dur, fps);
  const trackLin = track ? (track.muted ? 0 : dbToLinear(track.gainDb)) : 1;
  const baseGain = clampLinearGain(clip.gain * trackLin);
  if (baseGain === 0 || (clip.fadeInF === 0 && clip.fadeOutF === 0)) {
    return [
      { tMs: 0, v: baseGain },
      { tMs: durMs, v: baseGain },
    ];
  }

  const fadeInMs = framesToMs(clip.fadeInF, fps);
  const fadeOutMs = framesToMs(clip.fadeOutF, fps);
  const raw: VolumePoint[] = [{ tMs: 0, v: fadeInMs > 0 ? 0 : baseGain }];

  if (fadeInMs > 0) {
    raw.push({ tMs: fadeInMs, v: baseGain });
  }
  if (fadeOutMs > 0) {
    const fadeOutStartMs = Math.max(fadeInMs, durMs - fadeOutMs);
    if (fadeOutStartMs > raw[raw.length - 1]!.tMs) {
      raw.push({ tMs: fadeOutStartMs, v: baseGain });
    }
    if (durMs > raw[raw.length - 1]!.tMs) {
      raw.push({ tMs: durMs, v: 0 });
    } else {
      raw[raw.length - 1] = { tMs: durMs, v: 0 };
    }
  } else if (durMs > raw[raw.length - 1]!.tMs) {
    raw.push({ tMs: durMs, v: baseGain });
  }
  return capVolumePoints(raw, MAX_AUTOMATION_POINTS);
}

export function sliceEnvelopeToWindow(
  fullPoints: readonly VolumePoint[],
  offsetMs: number,
  windowDurMs: number,
): VolumePoint[] {
  if (offsetMs === 0 && fullPoints.length > 0 && fullPoints[fullPoints.length - 1]!.tMs === windowDurMs) {
    return capVolumePoints(fullPoints, MAX_AUTOMATION_POINTS);
  }
  const endMs = offsetMs + windowDurMs;
  const sliced: VolumePoint[] = [{ tMs: 0, v: interpolateAtMs(fullPoints, offsetMs) }];
  for (const pt of fullPoints) {
    if (pt.tMs > offsetMs && pt.tMs < endMs) {
      sliced.push({ tMs: pt.tMs - offsetMs, v: pt.v });
    }
  }
  if (windowDurMs > 0) {
    sliced.push({ tMs: windowDurMs, v: interpolateAtMs(fullPoints, endMs) });
  }
  return capVolumePoints(sliced, MAX_AUTOMATION_POINTS);
}

export function toVolumeAutomationPayload(envelope: readonly VolumePoint[]): VolumeAutomationPayload {
  const capped = capVolumePoints(envelope, MAX_AUTOMATION_POINTS);
  return {
    version: 1,
    lanes: [
      {
        target: 'volume',
        points: capped.map((pt) => ({ t: round6(pt.tMs / 1000), v: pt.v })),
      },
    ],
  };
}

export function buildAudioMixPlanStub(plan: TimelinePlan): {
  audio: AudioMixPlan;
  automationByClipId: Map<string, VolumeAutomationPayload>;
} {
  const trackById = new Map<string, Track>(plan.tracks.map((t) => [t.id, t]));
  const clips: AudioMixClip[] = [];
  const automationByClipId = new Map<string, VolumeAutomationPayload>();
  const { fps } = plan.settings;

  for (const clip of plan.clips) {
    if (clip.type !== 'media' || clip.src === null) continue;
    const mediaInfo = plan.media[clip.src.hash];
    const audible =
      clip.mediaKind === 'audio' ||
      (clip.mediaKind === 'video' && !clip.muteSource && (clip.src.hasAudio === true || mediaInfo?.hasAudio === true));
    if (!audible) continue;

    const envelope = buildFullClipEnvelope(clip, trackById.get(clip.track), fps);
    clips.push({
      id: clip.id,
      hash: clip.src.hash,
      ext: clip.src.ext,
      startMs: framesToMs(clip.start, fps),
      inMs: clip.inMs,
      durMs: framesToMs(clip.dur, fps),
      speed: clip.speed,
      envelope,
    });
    automationByClipId.set(clip.id, toVolumeAutomationPayload(envelope));
  }

  return {
    audio: { clips, sampleRate: 48000 },
    automationByClipId,
  };
}
