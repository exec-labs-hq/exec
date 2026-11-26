import type { TimelinePlan } from '../model/plan.js';
import { framesToMs } from '../model/time.js';
import type { Fps, MediaClip, Track } from '../model/types.js';
import {
  collectDuckBreakpoints,
  decimateVolumePoints,
  DEFAULT_DECIMATE_TOLERANCE_DB,
  DEFAULT_DUCK_ATTACK_MS,
  DEFAULT_DUCK_DB,
  DEFAULT_DUCK_HOLD_MS,
  DEFAULT_DUCK_RELEASE_MS,
  evaluateDuckFactorAtMs,
  extractVoiceSpeechSpans,
  type DuckingOptions,
  type PeaksLookup,
  type SpeechSpan,
} from './audio-ducking.js';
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

export interface BuildAudioMixPlanOptions {
  ducking?: boolean | DuckingOptions;
  peaksByHash?: PeaksLookup;
}

export const MAX_AUTOMATION_POINTS = 512;
const MAX_LINEAR_GAIN = 3.98;

export function dbToLinear(db: number): number {
  return Number.isFinite(db) ? Math.pow(10, db / 20) : 1;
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
  for (let i = 1; i <= maxPoints - 2; i++) {
    out.push(points[Math.round((i * (points.length - 1)) / (maxPoints - 1))]!);
  }
  out.push(points[points.length - 1]!);
  return out;
}

export function evaluateEnvelopeAtMs(points: readonly VolumePoint[], tMs: number): number {
  if (points.length === 0) return 0;
  if (tMs <= points[0]!.tMs) return points[0]!.v;
  const last = points[points.length - 1]!;
  if (tMs >= last.tMs) return last.v;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (tMs >= a.tMs && tMs <= b.tMs) {
      const span = b.tMs - a.tMs;
      return span <= 0 ? b.v : clampLinearGain(a.v + ((b.v - a.v) * (tMs - a.tMs)) / span);
    }
  }
  return last.v;
}

export function evaluateMixClipAtTimelineMs(clip: AudioMixClip, timelineMs: number): number {
  const localMs = timelineMs - clip.startMs;
  return localMs < 0 || localMs > clip.durMs ? 0 : evaluateEnvelopeAtMs(clip.envelope, localMs);
}

export function getPreviewParityPoints(
  plan: AudioMixPlan,
  sampleCount = 10,
): Record<string, VolumePoint[]> {
  const count = Math.max(2, Math.floor(sampleCount));
  const out: Record<string, VolumePoint[]> = {};
  for (const clip of plan.clips) {
    out[clip.id] = Array.from({ length: count }, (_, i) => {
      const tMs = Math.round((clip.durMs * i) / (count - 1));
      return { tMs, v: evaluateEnvelopeAtMs(clip.envelope, tMs) };
    });
  }
  return out;
}

export function buildFullClipEnvelope(
  clip: MediaClip,
  track: Track | undefined,
  fps: Fps,
  duckParams?: {
    spans: readonly SpeechSpan[];
    duckDb: number;
    attackMs: number;
    holdMs: number;
    releaseMs: number;
  },
): VolumePoint[] {
  const durMs = framesToMs(clip.dur, fps);
  const trackLin = track ? (track.muted ? 0 : dbToLinear(track.gainDb)) : 1;
  const baseGain = clampLinearGain(clip.gain * trackLin);
  if (baseGain === 0 || durMs <= 0) {
    return [{ tMs: 0, v: 0 }, { tMs: Math.max(0, durMs), v: 0 }];
  }

  const fadeInMs = framesToMs(clip.fadeInF, fps);
  const fadeOutMs = framesToMs(clip.fadeOutF, fps);
  const fadeOutStartMs = fadeOutMs > 0 ? Math.max(fadeInMs, durMs - fadeOutMs) : durMs;
  const clipStartMs = framesToMs(clip.start, fps);
  const spans = duckParams?.spans ?? [];
  const duckLin = duckParams && duckParams.duckDb < 0 ? dbToLinear(duckParams.duckDb) : 1;
  const attackMs = duckParams?.attackMs ?? DEFAULT_DUCK_ATTACK_MS;
  const holdMs = duckParams?.holdMs ?? DEFAULT_DUCK_HOLD_MS;
  const releaseMs = duckParams?.releaseMs ?? DEFAULT_DUCK_RELEASE_MS;

  const times = collectDuckBreakpoints(
    durMs, fadeInMs, fadeOutStartMs, clipStartMs, spans, attackMs, holdMs, releaseMs,
  );
  const raw = times.map((tMs) => {
    const inF = fadeInMs > 0 && tMs < fadeInMs ? tMs / fadeInMs : 1;
    const outF =
      fadeOutMs > 0 && tMs > fadeOutStartMs
        ? Math.max(0, (durMs - tMs) / Math.max(1, durMs - fadeOutStartMs))
        : 1;
    const duckF = evaluateDuckFactorAtMs(tMs, clipStartMs, spans, duckLin, attackMs, holdMs, releaseMs);
    return { tMs, v: clampLinearGain(baseGain * Math.min(inF, outF) * duckF) };
  });
  return decimateVolumePoints(raw, DEFAULT_DECIMATE_TOLERANCE_DB, MAX_AUTOMATION_POINTS);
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
  const sliced: VolumePoint[] = [{ tMs: 0, v: evaluateEnvelopeAtMs(fullPoints, offsetMs) }];
  for (const pt of fullPoints) {
    if (pt.tMs > offsetMs && pt.tMs < endMs) sliced.push({ tMs: pt.tMs - offsetMs, v: pt.v });
  }
  if (windowDurMs > 0) sliced.push({ tMs: windowDurMs, v: evaluateEnvelopeAtMs(fullPoints, endMs) });
  return decimateVolumePoints(sliced, DEFAULT_DECIMATE_TOLERANCE_DB, MAX_AUTOMATION_POINTS);
}

export function toVolumeAutomationPayload(envelope: readonly VolumePoint[]): VolumeAutomationPayload {
  const capped = capVolumePoints(envelope, MAX_AUTOMATION_POINTS);
  return {
    version: 1,
    lanes: [{ target: 'volume', points: capped.map((pt) => ({ t: round6(pt.tMs / 1000), v: pt.v })) }],
  };
}

export function buildAudioMixPlan(
  plan: TimelinePlan,
  options: BuildAudioMixPlanOptions = {},
): {
  audio: AudioMixPlan;
  automationByClipId: Map<string, VolumeAutomationPayload>;
  envelopeByClipId: Map<string, VolumePoint[]>;
} {
  const trackById = new Map<string, Track>(plan.tracks.map((t) => [t.id, t]));
  const duckCfg = typeof options.ducking === 'object' ? options.ducking : undefined;
  const explicitDuckOptIn =
    options.ducking === true ||
    (duckCfg !== undefined && (duckCfg.enabled === true || duckCfg.duckDb !== undefined));
  const duckAllowed = options.ducking !== false && duckCfg?.enabled !== false;
  const anyVoiceDuck = plan.clips.some((c) => {
    if (c.type !== 'media' || c.mediaKind !== 'audio' || c.src === null || c.gain <= 0) return false;
    const t = trackById.get(c.track);
    return t !== undefined && t.kind === 'voice' && !t.muted && t.duck === true;
  });
  const anyMusicOrSfxDuck = plan.tracks.some(
    (t) => (t.kind === 'music' || t.kind === 'sfx') && !t.muted && t.duck === true,
  );
  const voiceTrackDuckDb = plan.tracks.find(
    (t) => t.kind === 'voice' && !t.muted && t.duck !== false && typeof t.duckDb === 'number',
  )?.duckDb;
  const speechSpans =
    duckAllowed && (explicitDuckOptIn || anyVoiceDuck || anyMusicOrSfxDuck)
      ? extractVoiceSpeechSpans(plan, trackById, options.peaksByHash, duckCfg)
      : [];
  const clips: AudioMixClip[] = [];
  const automationByClipId = new Map<string, VolumeAutomationPayload>();
  const envelopeByClipId = new Map<string, VolumePoint[]>();
  const { fps } = plan.settings;

  for (const clip of plan.clips) {
    if (clip.type !== 'media' || clip.src === null) continue;
    const mediaInfo = plan.media[clip.src.hash];
    const audible =
      clip.mediaKind === 'audio' ||
      (clip.mediaKind === 'video' && !clip.muteSource && (clip.src.hasAudio === true || mediaInfo?.hasAudio === true));
    if (!audible) continue;

    const track = trackById.get(clip.track);
    const shouldDuck =
      duckAllowed &&
      speechSpans.length > 0 &&
      track !== undefined &&
      (track.kind === 'music' || track.kind === 'sfx') &&
      track.duck !== false &&
      (explicitDuckOptIn || track.duck === true || anyVoiceDuck);
    const envelope = buildFullClipEnvelope(
      clip,
      track,
      fps,
      shouldDuck
        ? {
            spans: speechSpans,
            duckDb: duckCfg?.duckDb ?? track?.duckDb ?? voiceTrackDuckDb ?? DEFAULT_DUCK_DB,
            attackMs: Math.max(0, duckCfg?.attackMs ?? DEFAULT_DUCK_ATTACK_MS),
            holdMs: Math.max(0, duckCfg?.holdMs ?? DEFAULT_DUCK_HOLD_MS),
            releaseMs: Math.max(0, duckCfg?.releaseMs ?? DEFAULT_DUCK_RELEASE_MS),
          }
        : undefined,
    );

    envelopeByClipId.set(clip.id, envelope);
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

  return { audio: { clips, sampleRate: 48000 }, automationByClipId, envelopeByClipId };
}

export const buildAudioMixPlanStub = buildAudioMixPlan;
