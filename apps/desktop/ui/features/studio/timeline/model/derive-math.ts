import type { Fps } from 'exec-video/model';
import { PEAKS_BUCKET_MS } from './layout.js';
import { clampZoom } from './zoom.js';

export interface SpriteSheetMeta {
  readonly count: number;
  readonly tileW: number;
  readonly tileH: number;
  readonly stepMs: number;
}

export interface SpriteTileRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

export interface VisibleClipSlice {
  readonly offsetPx: number;
  readonly widthPx: number;
}

export function sourceTimeMsAtClipPx(pxOffset: number, inMs: number, speed: number, fps: Fps, pxPerFrame: number): number {
  const frames = Math.max(0, pxOffset) / clampZoom(pxPerFrame);
  return Math.max(0, inMs + (frames / fps) * 1000 * Math.max(0.25, speed));
}

export function spriteTileIndexForTimeMs(sourceTimeMs: number, meta: SpriteSheetMeta): number {
  if (meta.count <= 1) return 0;
  const raw = Math.floor(Math.max(0, sourceTimeMs) / Math.max(1, meta.stepMs));
  return Math.max(0, Math.min(meta.count - 1, raw));
}

export function spriteTileIndexForColumn(colIndex: number, columnStepMs: number, inMs: number, speed: number, meta: SpriteSheetMeta): number {
  const sourceTimeMs = Math.max(0, inMs + Math.max(0, colIndex) * Math.max(1, columnStepMs) * Math.max(0.25, speed));
  return spriteTileIndexForTimeMs(sourceTimeMs, meta);
}

export function spriteTileRect(tileIndex: number, meta: SpriteSheetMeta): SpriteTileRect {
  const idx = meta.count <= 1 ? 0 : Math.max(0, Math.min(meta.count - 1, Math.floor(tileIndex)));
  return { sx: idx * meta.tileW, sy: 0, sw: meta.tileW, sh: meta.tileH };
}

const WHOLE_CLIP_CANVAS_MAX_PX = 1536;

export function computeVisibleClipSlice(
  clipLeftPx: number,
  clipWidthPx: number,
  scrollX: number,
  viewportWidthPx: number,
  marginPx = 64,
  stepPx = 0,
): VisibleClipSlice {
  const totalW = Math.max(0, clipWidthPx);
  const viewLo = Math.max(0, scrollX - marginPx);
  const viewHi = Math.max(viewLo, scrollX + Math.max(0, viewportWidthPx) + marginPx);
  const start = Math.max(clipLeftPx, viewLo);
  const end = Math.min(clipLeftPx + totalW, viewHi);
  if (end <= start) return { offsetPx: 0, widthPx: 0 };
  if (stepPx > 1) {
    if (totalW <= WHOLE_CLIP_CANVAS_MAX_PX) return { offsetPx: 0, widthPx: Math.ceil(totalW) };
    const offsetPx = Math.floor(Math.max(0, start - clipLeftPx) / stepPx) * stepPx;
    const endPx = Math.min(totalW, Math.ceil((end - clipLeftPx) / stepPx) * stepPx);
    return { offsetPx, widthPx: Math.min(2048, Math.max(1, Math.ceil(endPx - offsetPx))) };
  }
  return { offsetPx: Math.round(start - clipLeftPx), widthPx: Math.min(2048, Math.ceil(end - start)) };
}

export function samplePeakColumns(
  peaks: Uint8Array,
  args: { readonly widthPx: number; readonly offsetPx: number; readonly inMs: number; readonly speed: number; readonly fps: Fps; readonly pxPerFrame: number },
): Uint8Array {
  const cols = Math.max(0, Math.floor(args.widthPx));
  const out = new Uint8Array(cols);
  if (cols === 0 || peaks.length === 0) return out;
  for (let col = 0; col < cols; col++) {
    const x0 = args.offsetPx + col;
    const t0 = sourceTimeMsAtClipPx(x0, args.inMs, args.speed, args.fps, args.pxPerFrame);
    const t1 = sourceTimeMsAtClipPx(x0 + 1, args.inMs, args.speed, args.fps, args.pxPerFrame);
    const lo = Math.max(0, Math.floor(t0 / PEAKS_BUCKET_MS));
    const hi = Math.min(peaks.length, Math.max(lo + 1, Math.ceil(t1 / PEAKS_BUCKET_MS)));
    let maxVal = 0;
    for (let i = lo; i < hi; i++) if (peaks[i]! > maxVal) maxVal = peaks[i]!;
    out[col] = maxVal;
  }
  return out;
}
