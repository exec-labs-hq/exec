import { isMotionScene } from './scene-validation.js';
import type { MotionClip, SourceRef } from './types.js';
import type { ValidateOptions, Violation } from './invariants.js';

const MAX_MOTION_SOURCE_BYTES = 128 * 1024;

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

export function validateMotionClip(
  clip: MotionClip,
  options: ValidateOptions | undefined,
  out: Violation[],
  isValidSourceRef: (ref: SourceRef | null | undefined) => ref is SourceRef,
  lookupBytes: (ref: SourceRef | undefined, blobBytes?: ValidateOptions['blobBytes']) => number | undefined,
): number {
  if (!isValidSourceRef(clip.source)) {
    out.push({ code: 'src', id: clip.id, message: `Motion clip "${clip.id}" requires a valid source.` });
  }
  for (const asset of Object.values(clip.assets)) {
    if (!isValidSourceRef(asset)) {
      out.push({ code: 'src', id: clip.id, message: `Motion clip "${clip.id}" has an invalid asset reference.` });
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
  if (size > MAX_MOTION_SOURCE_BYTES) {
    out.push({ code: 'motion', id: clip.id, message: `Motion clip "${clip.id}" source exceeds 128 KiB.` });
  }
  return size;
}
