import { round6 } from '../compile/brand.js';
import type { Fps } from '../model/types.js';
import { EXPORT_AUDIO_KBPS } from './bitrate.js';
import type { MotionSpanJob } from './motion-spans.js';

export const BASE_HELPER_PEAK_MB = 220;
export const MOTION_CAPTURE_PEAK_MB = 330;

export interface ExportEstimate {
  estSeconds: number;
  estPeakMb: number;
  motionSeconds: number;
  bytes: number;
}

export interface EstimateExportInput {
  durationF: number;
  fps: Fps;
  videoKbps: number;
  audioKbps?: number;
  motionFrames?: number;
  motionSeconds?: number;
  motionSpans?: readonly Pick<MotionSpanJob, 'startF' | 'endF'>[];
}

function resolveMotionSeconds(input: EstimateExportInput): number {
  if (input.motionSeconds !== undefined) {
    return Number.isFinite(input.motionSeconds) ? Math.max(0, input.motionSeconds) : 0;
  }
  if (input.motionFrames !== undefined) {
    const frames = Number.isFinite(input.motionFrames) ? Math.max(0, input.motionFrames) : 0;
    return frames / input.fps;
  }
  if (input.motionSpans !== undefined) {
    let totalFrames = 0;
    for (const span of input.motionSpans) {
      totalFrames += Math.max(0, span.endF - span.startF);
    }
    return totalFrames / input.fps;
  }
  return 0;
}

export function estimateExport(input: EstimateExportInput): ExportEstimate {
  const safeDurF = Number.isFinite(input.durationF) ? Math.max(0, input.durationF) : 0;
  const durationS = safeDurF / input.fps;
  const rawMotionS = resolveMotionSeconds(input);
  const motionSeconds = round6(rawMotionS);
  const estSeconds = round6(0.15 * durationS + 1.4 * rawMotionS);
  const estPeakMb =
    motionSeconds > 0 ? BASE_HELPER_PEAK_MB + MOTION_CAPTURE_PEAK_MB : BASE_HELPER_PEAK_MB;

  const audioKbps = input.audioKbps ?? EXPORT_AUDIO_KBPS;
  const safeVideoKbps = Number.isFinite(input.videoKbps) ? Math.max(0, input.videoKbps) : 0;
  const safeAudioKbps = Number.isFinite(audioKbps) ? Math.max(0, audioKbps) : 0;
  const bytes =
    durationS <= 0 ? 0 : Math.round((durationS * (safeVideoKbps + safeAudioKbps) * 1000) / 8);

  return {
    estSeconds,
    estPeakMb,
    motionSeconds,
    bytes,
  };
}
