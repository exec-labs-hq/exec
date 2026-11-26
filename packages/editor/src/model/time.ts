import type { Clip, Fps, MotionClip } from './types.js';

export const SUPPORTED_FPS: readonly Fps[] = [24, 25, 30, 60] as const;

export function isSupportedFps(value: unknown): value is Fps {
  return value === 24 || value === 25 || value === 30 || value === 60;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function msToFrames(ms: number, fps: Fps): number {
  return normalizeZero(Math.round((ms * fps) / 1000));
}

export function framesToMs(frames: number, fps: Fps): number {
  return normalizeZero(Math.round((frames * 1000) / fps));
}

export function framesToSec(frames: number, fps: Fps): number {
  return normalizeZero(Math.round((frames * 1_000_000) / fps) / 1_000_000);
}

export function clampToFrame(value: number, min = 0, max = Infinity): number {
  const lower = Math.max(0, Math.ceil(min));
  if (!Number.isFinite(value)) return lower;
  const upper = Number.isFinite(max) ? Math.floor(max) : Infinity;
  const rounded = Math.round(value);
  if (rounded < lower) return normalizeZero(lower);
  if (rounded > upper) return normalizeZero(upper);
  return normalizeZero(rounded);
}

export function timelineDurationFrames(clips: readonly Pick<Clip, 'start' | 'dur'>[]): number {
  let maxEnd = 0;
  for (const clip of clips) {
    const end = clip.start + clip.dur;
    if (end > maxEnd) maxEnd = end;
  }
  return maxEnd;
}

export function boundaryToFrame(seconds: number, fps: Fps): number {
  return normalizeZero(Math.round(seconds * fps));
}

export function quantizeRangeToFrames(
  startSec: number,
  durationSec: number,
  fps: Fps,
): { startF: number; endF: number; durF: number } {
  const startF = boundaryToFrame(startSec, fps);
  const endF = boundaryToFrame(startSec + durationSec, fps);
  return { startF, endF, durF: Math.max(0, endF - startF) };
}

export interface VisibleMotionBeat {
  id: string;
  label: string;
  startF: number;
  endF: number;
  sourceStartMs: number;
  sourceEndMs: number;
  clippedStart: boolean;
  clippedEnd: boolean;
}

export function computeVisibleBeatRanges(
  clip: Pick<MotionClip, 'start' | 'dur' | 'inMs' | 'beats'>,
  fps: Fps,
): VisibleMotionBeat[] {
  const beats = clip.beats;
  if (!beats || beats.length === 0 || clip.dur <= 0) return [];
  const winStartMs = clip.inMs ?? 0;
  const winEndMs = winStartMs + (clip.dur * 1000) / fps;
  const clipEndF = clip.start + clip.dur;
  const out: VisibleMotionBeat[] = [];
  for (const beat of beats) {
    const beatEndMs = beat.startMs + beat.durationMs;
    const visStartMs = Math.max(beat.startMs, winStartMs);
    const visEndMs = Math.min(beatEndMs, winEndMs);
    if (visEndMs <= visStartMs) continue;
    const rawStartF = clip.start + boundaryToFrame((visStartMs - winStartMs) / 1000, fps);
    const rawEndF = clip.start + boundaryToFrame((visEndMs - winStartMs) / 1000, fps);
    const startF = Math.max(clip.start, Math.min(clipEndF - 1, rawStartF));
    const endF = Math.max(startF + 1, Math.min(clipEndF, rawEndF));
    out.push({
      id: beat.id,
      label: beat.label,
      startF,
      endF,
      sourceStartMs: visStartMs,
      sourceEndMs: visEndMs,
      clippedStart: beat.startMs < winStartMs - 0.5,
      clippedEnd: beatEndMs > winEndMs + 0.5,
    });
  }
  return out;
}
