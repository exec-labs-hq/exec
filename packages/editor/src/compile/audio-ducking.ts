import type { TimelinePlan } from '../model/plan.js';
import { framesToMs } from '../model/time.js';
import type { MediaClip, Track } from '../model/types.js';
import { round6 } from './brand.js';

export interface SpeechSpan {
  startMs: number;
  endMs: number;
}

export type PeaksBytes = Uint8Array | readonly number[];
export type PeaksLookup =
  | Readonly<Record<string, PeaksBytes>>
  | ReadonlyMap<string, PeaksBytes>;

export interface DuckingOptions {
  enabled?: boolean;
  duckDb?: number;
  attackMs?: number;
  holdMs?: number;
  releaseMs?: number;
  mergeGapMs?: number;
  minSilenceMs?: number;
  silenceThreshold?: number;
}

export const DEFAULT_DUCK_DB = -12;
export const DEFAULT_DUCK_ATTACK_MS = 150;
export const DEFAULT_DUCK_HOLD_MS = 0;
export const DEFAULT_DUCK_RELEASE_MS = 400;
export const DEFAULT_DUCK_MERGE_GAP_MS = 600;
export const DEFAULT_MIN_SILENCE_MS = 400;
export const DEFAULT_SILENCE_THRESHOLD = 2;
export const DEFAULT_DECIMATE_TOLERANCE_DB = 0.05;
const PEAKS_BUCKET_MS = 20;
const DB_FLOOR_LINEAR = 1e-5;

function lookupPeaks(hash: string, peaksByHash?: PeaksLookup): PeaksBytes | undefined {
  if (!peaksByHash) return undefined;
  if (peaksByHash instanceof Map) return peaksByHash.get(hash);
  return (peaksByHash as Readonly<Record<string, PeaksBytes>>)[hash];
}

function refineVoiceClipSpans(
  clip: MediaClip,
  clipStartMs: number,
  clipDurMs: number,
  peaks: PeaksBytes | undefined,
  silenceThreshold: number,
  minSilenceMs: number,
): SpeechSpan[] {
  if (!peaks || peaks.length === 0) {
    return [{ startMs: clipStartMs, endMs: clipStartMs + clipDurMs }];
  }

  const activeLocal: SpeechSpan[] = [];
  const speed = clip.speed > 0 ? clip.speed : 1;
  for (let b = 0; b < peaks.length; b++) {
    if ((peaks[b] ?? 0) <= silenceThreshold) continue;
    const srcStart = b * PEAKS_BUCKET_MS;
    const srcEnd = (b + 1) * PEAKS_BUCKET_MS;
    const localStart = Math.max(0, (srcStart - clip.inMs) / speed);
    const localEnd = Math.min(clipDurMs, (srcEnd - clip.inMs) / speed);
    if (localEnd <= localStart) continue;

    const prev = activeLocal[activeLocal.length - 1];
    if (prev && localStart - prev.endMs <= minSilenceMs) {
      prev.endMs = Math.max(prev.endMs, localEnd);
    } else {
      activeLocal.push({ startMs: localStart, endMs: localEnd });
    }
  }

  const out: SpeechSpan[] = [];
  for (const seg of activeLocal) {
    const startMs = Math.round(clipStartMs + seg.startMs);
    const endMs = Math.round(clipStartMs + seg.endMs);
    if (endMs > startMs) out.push({ startMs, endMs });
  }
  return out;
}

export function extractVoiceSpeechSpans(
  plan: TimelinePlan,
  trackById: ReadonlyMap<string, Track>,
  peaksByHash?: PeaksLookup,
  options?: DuckingOptions,
): SpeechSpan[] {
  const { fps } = plan.settings;
  const silenceThreshold = options?.silenceThreshold ?? DEFAULT_SILENCE_THRESHOLD;
  const minSilenceMs = options?.minSilenceMs ?? DEFAULT_MIN_SILENCE_MS;
  const attackMs = Math.max(0, options?.attackMs ?? DEFAULT_DUCK_ATTACK_MS);
  const holdMs = Math.max(0, options?.holdMs ?? DEFAULT_DUCK_HOLD_MS);
  const releaseMs = Math.max(0, options?.releaseMs ?? DEFAULT_DUCK_RELEASE_MS);
  const mergeGapMs = Math.max(
    options?.mergeGapMs ?? DEFAULT_DUCK_MERGE_GAP_MS,
    attackMs + holdMs + releaseMs,
  );

  const raw: SpeechSpan[] = [];
  for (const clip of plan.clips) {
    if (clip.type !== 'media' || clip.mediaKind !== 'audio' || clip.src === null || clip.gain <= 0) {
      continue;
    }
    const track = trackById.get(clip.track);
    if (!track || track.kind !== 'voice' || track.muted || track.duck === false) {
      continue;
    }
    const startMs = framesToMs(clip.start, fps);
    const durMs = framesToMs(clip.dur, fps);
    if (durMs <= 0) continue;
    const peaks = lookupPeaks(clip.src.hash, peaksByHash);
    raw.push(...refineVoiceClipSpans(clip, startMs, durMs, peaks, silenceThreshold, minSilenceMs));
  }

  if (raw.length <= 1) return raw;
  raw.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const merged: SpeechSpan[] = [{ ...raw[0]! }];
  for (let i = 1; i < raw.length; i++) {
    const next = raw[i]!;
    const curr = merged[merged.length - 1]!;
    if (next.startMs - curr.endMs < mergeGapMs) {
      curr.endMs = Math.max(curr.endMs, next.endMs);
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
}

export function evaluateDuckFactorAtMs(
  localMs: number,
  clipStartMs: number,
  spans: readonly SpeechSpan[],
  duckLin: number,
  attackMs: number,
  holdMs: number,
  releaseMs: number,
): number {
  if (spans.length === 0 || duckLin >= 1) return 1;
  let minFactor = 1;
  for (const span of spans) {
    const s = span.startMs - clipStartMs;
    const e = span.endMs - clipStartMs + holdMs;
    const aStart = s - attackMs;
    const rEnd = e + releaseMs;
    if (localMs <= aStart || localMs >= rEnd) continue;
    let factor = duckLin;
    if (localMs < s) {
      factor = attackMs > 0 ? 1 + ((duckLin - 1) * (localMs - aStart)) / attackMs : duckLin;
    } else if (localMs > e) {
      factor = releaseMs > 0 ? duckLin + ((1 - duckLin) * (localMs - e)) / releaseMs : 1;
    }
    if (factor < minFactor) minFactor = factor;
  }
  return minFactor;
}

export function collectDuckBreakpoints(
  durMs: number,
  fadeInMs: number,
  fadeOutStartMs: number,
  clipStartMs: number,
  spans: readonly SpeechSpan[],
  attackMs: number,
  holdMs: number,
  releaseMs: number,
): number[] {
  const pts = new Set<number>([0, durMs]);
  if (fadeInMs > 0 && fadeInMs < durMs) pts.add(fadeInMs);
  if (fadeOutStartMs > 0 && fadeOutStartMs < durMs) pts.add(fadeOutStartMs);

  const addClamped = (t: number): void => {
    pts.add(Math.max(0, Math.min(durMs, Math.round(t))));
  };
  const addRampGrid = (r0: number, r1: number): void => {
    const lo = Math.max(0, Math.ceil(r0));
    const hi = Math.min(durMs, Math.floor(r1));
    for (let t = lo + PEAKS_BUCKET_MS; t < hi; t += PEAKS_BUCKET_MS) pts.add(t);
  };

  for (const span of spans) {
    const s = span.startMs - clipStartMs;
    const e = span.endMs - clipStartMs + holdMs;
    const aStart = s - attackMs;
    const rEnd = e + releaseMs;
    if (rEnd <= 0 || aStart >= durMs) continue;
    addClamped(aStart);
    addClamped(s);
    addClamped(e);
    addClamped(rEnd);

    if (fadeInMs > 0) {
      addRampGrid(Math.max(0, aStart), Math.min(fadeInMs, s));
      addRampGrid(Math.max(0, e), Math.min(fadeInMs, rEnd));
    }
    if (fadeOutStartMs < durMs) {
      addRampGrid(Math.max(fadeOutStartMs, aStart), Math.min(durMs, s));
      addRampGrid(Math.max(fadeOutStartMs, e), Math.min(durMs, rEnd));
    }
  }
  return [...pts].sort((a, b) => a - b);
}

function linearToDbWithFloor(v: number): number {
  return 20 * Math.log10(Math.max(v, DB_FLOOR_LINEAR));
}

function interpSegV(a: { tMs: number; v: number }, b: { tMs: number; v: number }, tMs: number): number {
  const span = b.tMs - a.tMs;
  if (span <= 0) return b.v;
  return a.v + ((b.v - a.v) * (tMs - a.tMs)) / span;
}

export function decimateVolumePoints(
  points: readonly { tMs: number; v: number }[],
  toleranceDb = DEFAULT_DECIMATE_TOLERANCE_DB,
  maxPoints = 512,
): Array<{ tMs: number; v: number }> {
  if (points.length <= 2) {
    return points.map((p) => ({ tMs: p.tMs, v: round6(p.v) }));
  }
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [i, j] = stack.pop()!;
    if (j <= i + 1) continue;
    const a = points[i]!;
    const b = points[j]!;
    let maxErr = -1;
    let maxIdx = -1;
    for (let k = i + 1; k < j; k++) {
      const pt = points[k]!;
      const pred = interpSegV(a, b, pt.tMs);
      const err = Math.abs(linearToDbWithFloor(pt.v) - linearToDbWithFloor(pred));
      if (err > maxErr) {
        maxErr = err;
        maxIdx = k;
      }
    }
    if (maxErr > toleranceDb && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([i, maxIdx], [maxIdx, j]);
    }
  }

  const out: Array<{ tMs: number; v: number }> = [];
  for (let idx = 0; idx < points.length; idx++) {
    if (keep[idx] === 1) out.push({ tMs: points[idx]!.tMs, v: round6(points[idx]!.v) });
  }

  if (maxPoints >= 2 && out.length > maxPoints) {
    while (out.length > maxPoints) {
      let bestIdx = 1;
      let bestErr = Number.POSITIVE_INFINITY;
      for (let m = 1; m < out.length - 1; m++) {
        const pred = interpSegV(out[m - 1]!, out[m + 1]!, out[m]!.tMs);
        const err = Math.abs(linearToDbWithFloor(out[m]!.v) - linearToDbWithFloor(pred));
        if (err < bestErr) {
          bestErr = err;
          bestIdx = m;
        }
      }
      out.splice(bestIdx, 1);
    }
  } else if (maxPoints === 1) {
    return [out[0]!];
  }
  return out;
}
