import type { Fps } from '../model/types.js';

export type ExportQuality = 'standard' | 'draft';
export type ExportSizePreset = 'project' | '1080p' | '4k' | '720p';
export type ExportSizeOption =
  | ExportSizePreset
  | { readonly width: number; readonly height: number };

export const STANDARD_BASE_KBPS = 8000;
export const DRAFT_VIDEO_KBPS = 3000;
export const MAX_VIDEO_KBPS = 40000;
export const EXPORT_AUDIO_KBPS = 192 as const;
export const EXPORT_KEYFRAME_SEC = 2 as const;

const MIN_EXPORT_DIM = 240;
const MAX_EXPORT_DIM = 3840;

export function toEvenDimension(value: number): number {
  if (!Number.isFinite(value)) return MIN_EXPORT_DIM;
  const clamped = Math.min(MAX_EXPORT_DIM, Math.max(MIN_EXPORT_DIM, value));
  const even = Math.round(clamped / 2) * 2;
  return Math.min(MAX_EXPORT_DIM, Math.max(MIN_EXPORT_DIM, even));
}

function targetShortEdgeForPreset(preset: Exclude<ExportSizePreset, 'project'>): number {
  if (preset === '720p') return 720;
  if (preset === '1080p') return 1080;
  return 2160;
}

export function resolveExportDimensions(
  projectWidth: number,
  projectHeight: number,
  size: ExportSizeOption = 'project',
  quality: ExportQuality = 'standard',
): { width: number; height: number } {
  // A draft never upscales: capture stays at the project size, so a larger frame would leave the picture in one corner.
  const draftSize: ExportSizeOption = Math.min(projectWidth, projectHeight) > 720 ? '720p' : 'project';
  const effectiveSize: ExportSizeOption = quality === 'draft' ? draftSize : size;
  if (typeof effectiveSize === 'object') {
    return {
      width: toEvenDimension(effectiveSize.width),
      height: toEvenDimension(effectiveSize.height),
    };
  }
  if (effectiveSize === 'project') {
    return {
      width: toEvenDimension(projectWidth),
      height: toEvenDimension(projectHeight),
    };
  }

  const safeW = Math.max(1, projectWidth);
  const safeH = Math.max(1, projectHeight);
  const shortSide = Math.min(safeW, safeH);
  const longSide = Math.max(safeW, safeH);
  const targetShort = targetShortEdgeForPreset(effectiveSize);
  const scale = Math.min(targetShort / shortSide, MAX_EXPORT_DIM / longSide);
  return {
    width: toEvenDimension(safeW * scale),
    height: toEvenDimension(safeH * scale),
  };
}

export function computeVideoKbps(
  width: number,
  height: number,
  fps: Fps,
  quality: ExportQuality = 'standard',
): number {
  if (quality === 'draft') {
    return DRAFT_VIDEO_KBPS;
  }
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const scaled = Math.round((STANDARD_BASE_KBPS * safeW * safeH * fps) / (1920 * 1080 * 30));
  return Math.min(MAX_VIDEO_KBPS, Math.max(1, scaled));
}
