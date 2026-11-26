import type { Fps } from 'exec-video/model';

function pad2(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(2, '0');
}

export function frameToSeconds(frame: number, fps: Fps): number {
  if (!Number.isFinite(frame) || frame <= 0) return 0;
  return Math.round((frame * 1_000_000) / fps) / 1_000_000;
}

export function formatFrameSeconds(frame: number, fps: Fps): string {
  return `${frameToSeconds(frame, fps).toFixed(3)}s`;
}

export function secondsToFrame(seconds: number, fps: Fps, maxFrame = Infinity): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  const raw = Math.round(seconds * fps);
  return Math.max(0, Math.min(Number.isFinite(maxFrame) ? Math.floor(maxFrame) : raw, raw));
}

export function formatTimecode(frame: number, fps: Fps): string {
  const clamped = Number.isFinite(frame) && frame > 0 ? Math.floor(frame) : 0;
  const totalSeconds = Math.floor(clamped / fps);
  const remFrames = clamped % fps;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${pad2(minutes)}:${pad2(seconds)}:${pad2(remFrames)}`;
}

export function formatDurationReadout(currentFrame: number, durationFrames: number, fps: Fps): string {
  return `${formatTimecode(currentFrame, fps)} / ${formatTimecode(durationFrames, fps)}`;
}

export function formatRulerLabel(frame: number, fps: Fps): string {
  const totalSeconds = Math.floor(Math.max(0, frame) / fps);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${pad2(seconds)}`;
}
