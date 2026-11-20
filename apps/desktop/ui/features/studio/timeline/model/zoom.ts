import type { Fps } from 'exec-video/model';
import { formatRulerLabel } from './time-format.js';

export const MIN_PX_PER_FRAME = 0.25;
export const MAX_PX_PER_FRAME = 40;
export const DEFAULT_PX_PER_FRAME = 2;

export interface RulerTick {
  readonly frame: number;
  readonly x: number;
  readonly major: boolean;
  readonly label: string | null;
}

export function clampZoom(pxPerFrame: number): number {
  if (!Number.isFinite(pxPerFrame) || pxPerFrame <= 0) return DEFAULT_PX_PER_FRAME;
  return Math.max(MIN_PX_PER_FRAME, Math.min(MAX_PX_PER_FRAME, pxPerFrame));
}

export function frameToPx(frame: number, pxPerFrame: number): number {
  if (!Number.isFinite(frame) || frame <= 0) return 0;
  return frame * clampZoom(pxPerFrame);
}

export function pxToFrame(px: number, pxPerFrame: number, maxFrame = Infinity): number {
  if (!Number.isFinite(px) || px <= 0) return 0;
  const raw = Math.round(px / clampZoom(pxPerFrame));
  return Math.max(0, Math.min(Number.isFinite(maxFrame) ? Math.floor(maxFrame) : raw, raw));
}

const MAJOR_SECOND_STEPS = [1, 2, 5, 10, 15, 30, 60, 120] as const;

export function computeRulerTicks(
  startFrame: number,
  endFrame: number,
  fps: Fps,
  pxPerFrame: number,
): RulerTick[] {
  const zoom = clampZoom(pxPerFrame);
  const pxPerSec = fps * zoom;
  let stepSeconds = MAJOR_SECOND_STEPS[MAJOR_SECOND_STEPS.length - 1]!;
  for (const candidate of MAJOR_SECOND_STEPS) {
    if (candidate * pxPerSec >= 72) {
      stepSeconds = candidate;
      break;
    }
  }
  const majorFrames = stepSeconds * fps;
  const minorFrames = Math.max(1, Math.round(majorFrames / 4));
  const lo = Math.max(0, Math.floor(startFrame / minorFrames) * minorFrames);
  const hi = Math.max(lo, Math.ceil(endFrame));
  const ticks: RulerTick[] = [];
  for (let f = lo; f <= hi; f += minorFrames) {
    const major = f % majorFrames === 0;
    ticks.push({
      frame: f,
      x: f * zoom,
      major,
      label: major ? formatRulerLabel(f, fps) : null,
    });
  }
  return ticks;
}
