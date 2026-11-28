import {
  GLB_EXT,
  MAX_CONCURRENT_3D_CLIPS,
  MAX_GLB_BYTES,
  MAX_SCENE3D_SOURCE_BYTES,
  MOTION3D_EXT,
} from '../scene3d/types.js';
import { SCENE_IMAGE_EXTENSIONS } from './scene.js';
import { isMotionScene } from './scene-validation.js';
import type { Clip, MotionClip, SourceRef } from './types.js';
import type { ValidateOptions, Violation } from './invariants.js';

const MAX_MOTION_SOURCE_BYTES = 128 * 1024;
const ALLOWED_HTML_ONLY_ASSET_EXTS: Readonly<Record<string, true>> = {
  html: true, svg: true, avif: true, woff: true, ttf: true, otf: true,
};

const MAX_MOTION_BEATS = 200;
const MAX_SOURCE_PATH_LEN = 260;
const MAX_PRECISE_MS = Number.MAX_SAFE_INTEGER / 1000;

function isSafeSourcePath(path: string): boolean {
  if (path.length === 0 || path.length > MAX_SOURCE_PATH_LEN) return false;
  if (path.startsWith('/') || path.startsWith('\\')) return false;
  for (let i = 0; i < path.length; i += 1) {
    const code = path.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  const parts = path.split(/[/\\]/);
  return !parts.some((seg) => seg === '..');
}

export function validateMotionMetadata(clip: MotionClip, out: Violation[]): void {
  if (clip.inMs !== undefined && (!Number.isFinite(clip.inMs) || clip.inMs < 0 || clip.inMs > MAX_PRECISE_MS)) {
    out.push({ code: 'range', id: clip.id, message: `Motion clip "${clip.id}" source start is out of range.` });
  }
  if (clip.sourceDurationMs !== undefined && (
    !Number.isFinite(clip.sourceDurationMs) || clip.sourceDurationMs <= (clip.inMs ?? 0) || clip.sourceDurationMs > MAX_PRECISE_MS
  )) {
    out.push({ code: 'range', id: clip.id, message: `Motion clip "${clip.id}" source duration must exceed its source start.` });
  }
  if (clip.sourcePath !== undefined && (typeof clip.sourcePath !== 'string' || !isSafeSourcePath(clip.sourcePath))) {
    out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" has an invalid sourcePath.` });
  }
  if (clip.beats !== undefined) {
    if (!Array.isArray(clip.beats) || clip.beats.length > MAX_MOTION_BEATS) {
      out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" beats must be an array of at most ${MAX_MOTION_BEATS} items.` });
      return;
    }
    for (const beat of clip.beats) {
      if (
        !beat ||
        typeof beat.id !== 'string' ||
        beat.id.trim().length === 0 ||
        typeof beat.label !== 'string' ||
        beat.label.trim().length === 0 ||
        !Number.isFinite(beat.startMs) ||
        beat.startMs < 0 ||
        !Number.isFinite(beat.durationMs) ||
        beat.durationMs <= 0
      ) {
        out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" contains an invalid beat.` });
        break;
      }
    }
  }
}

function isAllowedMotionAssetExt(ext: string, isMotion3D: boolean): boolean {
  if (SCENE_IMAGE_EXTENSIONS.has(ext) || ext === 'woff2' || ext === GLB_EXT) return true;
  return !isMotion3D && Object.hasOwn(ALLOWED_HTML_ONLY_ASSET_EXTS, ext);
}

export function validateMotionClip(
  clip: MotionClip,
  options: ValidateOptions | undefined,
  out: Violation[],
  isValidSourceRef: (ref: SourceRef | null | undefined) => ref is SourceRef,
  lookupBytes: (ref: SourceRef | undefined, blobBytes?: ValidateOptions['blobBytes']) => number | undefined,
): number {
  const validSource =
    isValidSourceRef(clip.source) &&
    (clip.source.ext === 'html' || clip.source.ext === MOTION3D_EXT);
  if (!validSource) {
    out.push({ code: 'src', id: clip.id, message: `Motion clip "${clip.id}" requires a valid html or motion3d source.` });
  }
  const isMotion3D = clip.source?.ext === MOTION3D_EXT;
  for (const asset of Object.values(clip.assets)) {
    if (!isValidSourceRef(asset) || !isAllowedMotionAssetExt(asset.ext, isMotion3D)) {
      out.push({ code: 'src', id: clip.id, message: `Motion clip "${clip.id}" has an invalid asset reference.` });
      continue;
    }
    if (asset.ext === GLB_EXT && (lookupBytes(asset, options?.blobBytes) ?? 0) > MAX_GLB_BYTES) {
      out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" GLB asset exceeds 32 MiB.` });
    }
  }
  if (clip.scene !== undefined && !isMotionScene(clip.scene)) {
    out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" has invalid scene layers.` });
  }
  const declared = new Set(clip.paramDefs.map((d) => d.key));
  for (const key of Object.keys(clip.params)) {
    if (!declared.has(key)) {
      out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" param "${key}" is not declared in paramDefs.` });
    }
  }
  validateMotionMetadata(clip, out);
  const size = lookupBytes(clip.source, options?.blobBytes) ?? 0;
  const maxBytes = isMotion3D ? MAX_SCENE3D_SOURCE_BYTES : MAX_MOTION_SOURCE_BYTES;
  if (size > maxBytes) {
    out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" source exceeds 128 KiB.` });
  }
  return size;
}

export function validateMotion3DConcurrency(clips: readonly Clip[], out: Violation[]): void {
  let spans: Array<{ frame: number; delta: 1 | -1 }> | undefined;
  let count3d = 0;
  for (const clip of clips) {
    if (clip.type !== 'motion' || clip.source?.ext !== MOTION3D_EXT) continue;
    if (!Number.isInteger(clip.start) || clip.start < 0 || !Number.isInteger(clip.dur) || clip.dur < 1) continue;
    count3d += 1;
    spans ??= [];
    spans.push({ frame: clip.start, delta: 1 }, { frame: clip.start + clip.dur, delta: -1 });
  }
  if (!spans || count3d <= MAX_CONCURRENT_3D_CLIPS) return;
  spans.sort((a, b) => a.frame - b.frame || a.delta - b.delta);
  let active = 0;
  for (const ev of spans) {
    active += ev.delta;
    if (active > MAX_CONCURRENT_3D_CLIPS) {
      out.push({
        code: 'motion3d_concurrency',
        message: 'At most 2 3D motion scenes can be visible at the same frame.',
      });
      return;
    }
  }
}
