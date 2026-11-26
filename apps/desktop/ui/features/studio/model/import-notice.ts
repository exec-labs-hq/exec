import type { StudioFileOperationStatus, StudioImportIssue } from './file-operation.js';
import {
  MAX_DISPLAY_NAME_CHARS,
  MAX_IMPORT_FILES,
  NATIVE_AUDIO_MAX_MIB,
  NATIVE_DIMENSION_MAX,
  NATIVE_FILE_MAX_BYTES,
  NATIVE_FILE_MAX_MIB,
  NATIVE_IMAGE_MAX_MP,
  NATIVE_VIDEO_MAX_MIB,
  SUPPORTED_IMAGE_FORMATS_LABEL,
  UNSUPPORTED_VIDEO_FORMAT_MESSAGE,
} from './media-policy.js';

export const IMPORT_FAILED =
  `This image can't be added. Use ${SUPPORTED_IMAGE_FORMATS_LABEL} under ${NATIVE_FILE_MAX_MIB} MB.`;

export interface CanvasImportToastData {
  readonly id: unknown;
  readonly tone: 'error' | 'warning';
  readonly title: string;
  readonly description: string;
  readonly badge?: string;
}

const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/**
 * Re-validates a native basename before displaying it in UI copy. Paired with `sanitize_file_name`
 * in `apps/desktop/src-tauri/src/studio/import_diagnostics.rs` (Rust strips unsafe chars and
 * truncates at 80 chars with `...`; TS rejects any string that violates those invariants while
 * preserving valid `..` substrings such as `photo..final.png` or `...` suffixes).
 */
export function safeFileName(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_DISPLAY_NAME_CHARS || trimmed === '.' || trimmed === '..') {
    return null;
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || UNSAFE_NAME_CHARS.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Formats byte counts in binary megabytes (`1024 * 1024`), matching the native `100 * 1024 * 1024`
 * admission ceiling and clamping values above `100 MiB` to `>= 100.1 MB` so they never round down.
 */
export function formatMegabytes(bytes: number | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  const rawMib = bytes / (1024 * 1024);
  const rounded = bytes > NATIVE_FILE_MAX_BYTES
    ? Math.max(NATIVE_FILE_MAX_MIB + 0.1, Math.round(rawMib * 10) / 10)
    : Math.max(0.1, Math.round(rawMib * 10) / 10);
  return Number.isInteger(rounded) ? `${rounded} MB` : `${rounded.toFixed(1)} MB`;
}

interface IssueCopy {
  title: string;
  description: string;
  badge?: string;
}

type IssueFormatter = (ctx: {
  issue: StudioImportIssue;
  name: string | null;
  extraSuffix: string;
}) => IssueCopy;

function limitLabelFor(mediaKind: StudioImportIssue['mediaKind']): { noun: string; limit: string } {
  if (mediaKind === 'audio') return { noun: 'audio', limit: `${NATIVE_AUDIO_MAX_MIB} MB` };
  if (mediaKind === 'video') return { noun: 'video', limit: `${Math.round(NATIVE_VIDEO_MAX_MIB / 1024)} GB` };
  return { noun: 'image', limit: `${NATIVE_FILE_MAX_MIB} MB` };
}

const ISSUE_FORMATTERS: Readonly<Record<string, IssueFormatter>> = {
  file_too_large: ({ issue, name, extraSuffix }) => {
    const { noun, limit } = limitLabelFor(issue.mediaKind);
    const size = formatMegabytes(issue.bytes);
    const subject = name
      ? size ? `"${name}" is ${size}, which` : `"${name}"`
      : size ? `This ${noun} is ${size}, which` : `This ${noun}`;
    return {
      title: `Can't import ${noun}`,
      badge: `Max ${limit}`,
      description: `${subject} exceeds the ${limit} maximum limit.${extraSuffix}`,
    };
  },
  converted_too_large: ({ name, extraSuffix }) => ({
    title: "Can't import image",
    badge: `Max ${NATIVE_FILE_MAX_MIB} MB`,
    description: `${name ? `"${name}"` : 'This image'} exceeded the ${NATIVE_FILE_MAX_MIB} MB Canvas limit after lossless conversion.${extraSuffix}`,
  }),
  dimensions_too_large: ({ issue, name, extraSuffix }) => {
    const dims = typeof issue.width === 'number' && typeof issue.height === 'number' && issue.width > 0 && issue.height > 0
      ? ` (${issue.width.toLocaleString('en-US')} x ${issue.height.toLocaleString('en-US')} px)`
      : '';
    return {
      title: 'Image resolution is too large',
      badge: `Max ${NATIVE_IMAGE_MAX_MP} MP`,
      description: `${name ? `"${name}"${dims}` : `This image${dims}`} exceeds the ${NATIVE_IMAGE_MAX_MP} MP limit (up to ${NATIVE_DIMENSION_MAX.toLocaleString('en-US')} px per side).${extraSuffix}`,
    };
  },
  unsupported_format: ({ name, extraSuffix }) => ({
    title: 'Unsupported image format',
    badge: 'Formats',
    description: `${name ? `"${name}" isn't supported.` : "This file format isn't supported."} Choose ${SUPPORTED_IMAGE_FORMATS_LABEL}.${extraSuffix}`,
  }),
  unsupported_video_format: () => ({
    title: 'Unsupported video format',
    badge: 'MP4 or MOV',
    description: UNSUPPORTED_VIDEO_FORMAT_MESSAGE,
  }),
  audio_requires_editor: ({ name, extraSuffix }) => ({
    title: 'Audio belongs in Editor',
    description: `Add ${name ? `"${name}"` : 'this audio file'} to an Editor timeline.${extraSuffix}`,
  }),
  cloud_not_downloaded: ({ name, extraSuffix }) => ({
    title: 'Image is still in iCloud',
    badge: 'iCloud',
    description: `${name ? `Download "${name}"` : 'Download this image'} in Finder first, then import it again.${extraSuffix}`,
  }),
  too_many_files: () => ({
    title: 'Too many files selected',
    badge: `Max ${MAX_IMPORT_FILES} files`,
    description: `You can import up to ${MAX_IMPORT_FILES} images at a time.`,
  }),
  unreadable_file: ({ name, extraSuffix }) => ({
    title: "Can't read image file",
    description: `${name ? `"${name}"` : 'This image'} could not be read or appears damaged.${extraSuffix}`,
  }),
  busy: () => ({
    title: "Can't import image right now",
    description: 'Another action is in progress or the target layer is locked. Try again in a moment.',
  }),
};

export const HANDLED_IMPORT_ISSUE_CODES = Object.freeze(Object.keys(ISSUE_FORMATTERS));

function describeIssue(issue: StudioImportIssue, code: string): IssueCopy | null {
  const formatter = ISSUE_FORMATTERS[code];
  if (!formatter) return null;
  const name = safeFileName(issue.fileName);
  const extraCount = typeof issue.failedCount === 'number' && issue.failedCount > 1 ? issue.failedCount - 1 : 0;
  const extraSuffix = extraCount > 0 ? ` (${extraCount} more also failed.)` : '';
  return formatter({ issue, name, extraSuffix });
}

/** Converts a native import status into structured toast copy without ever reading raw error.message. */
export function formatImportToast(
  status: StudioFileOperationStatus | null,
  refusedToken: unknown,
  mode: 'import' | 'replace' = 'import',
): CanvasImportToastData | null {
  if (status?.state === 'failed') {
    const issue: StudioImportIssue = status.error.details ?? { code: status.error.code };
    const mapped = describeIssue(issue, issue.code || status.error.code);
    if (mapped) {
      const title = mode === 'replace' && mapped.title.startsWith("Can't import") ? "Can't replace image" : mapped.title;
      return { id: status, tone: 'error', ...mapped, title };
    }
    return mode === 'import'
      ? { id: status, tone: 'error', title: "Can't import image", description: IMPORT_FAILED }
      : null;
  }
  if (status?.state === 'completed' && status.result.kind === 'import' && status.result.skipped?.length) {
    const skipped = status.result.skipped;
    const first = skipped[0]!;
    const mapped = describeIssue({ ...first, failedCount: skipped.length }, first.code);
    const imported = status.result.hashes.length;
    return {
      id: status,
      tone: 'warning',
      title: `Imported ${imported} ${imported === 1 ? 'image' : 'images'} - ${skipped.length} skipped`,
      badge: mapped?.badge,
      description: mapped?.description ?? IMPORT_FAILED,
    };
  }
  if (refusedToken !== null && refusedToken !== undefined) {
    return { id: refusedToken, tone: 'error', title: "Can't import image", description: IMPORT_FAILED };
  }
  return null;
}
