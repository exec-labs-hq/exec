import type { Clip, Fps } from './types.js';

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
