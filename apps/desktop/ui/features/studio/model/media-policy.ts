import type * as Y from "yjs";
import type { MediaKind, MediaRecordSnapshot, MediaSource } from "./media-contracts.js";

/** Root-accepted parameters (contracts 8.6, s8-media-hydration-ports.md 4.1). */
export const RAW_CACHE_MAX_BYTES = 350 * 1024 * 1024;
export const RAW_CACHE_MAX_ENTRIES = 512;
export const ASSEMBLY_MAX_BYTES = 200 * 1024 * 1024;
/** Admitted (queued + active) keys across all attachments. */
export const INTAKE_MAX = 64;
/** FIFO of admitted-not-started keys. */
export const QUEUE_MAX = 64;
export const ACTIVE_IMAGES_MAX = 2;
export const RANGE_MAX_BYTES = 8 * 1024 * 1024;
/** Captured ONCE at intake admission and never reset. */
export const ADMISSION_DEADLINE_MS = 30_000;
/** A failed key is retried only by a LATER frame at least this old. */
export const FAILURE_RETRY_MS = 5_000;
export const ENSURE_FAILED_LIST_MAX = 64;

/** Shared native limits and format list (must match `media_registry.rs` and `media-limits.ts`). */
export const NATIVE_FILE_MAX_MIB = 100;
export const NATIVE_FILE_MAX_BYTES = NATIVE_FILE_MAX_MIB * 1024 * 1024;
export const NATIVE_AUDIO_MAX_MIB = 512;
export const NATIVE_AUDIO_MAX_BYTES = NATIVE_AUDIO_MAX_MIB * 1024 * 1024;
export const NATIVE_VIDEO_MAX_MIB = 8_192;
export const NATIVE_VIDEO_MAX_BYTES = NATIVE_VIDEO_MAX_MIB * 1024 * 1024;
export const NATIVE_IMAGE_MAX_MP = 64;
export const NATIVE_IMAGE_MAX_PIXELS = NATIVE_IMAGE_MAX_MP * 1_000_000;
export const NATIVE_DIMENSION_MAX = 16_384;
export const MAX_IMPORT_FILES = 64;
export const MAX_DISPLAY_NAME_CHARS = 80;
export const SUPPORTED_IMPORT_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "heic",
  "heif",
  "hif",
  "avif",
  "tiff",
  "tif",
  "bmp",
] as const;
export const SUPPORTED_VIDEO_EXTENSIONS = ["mp4", "mov", "m4v"] as const;
export const SUPPORTED_AUDIO_EXTENSIONS = ["m4a", "mp3", "wav", "aac", "aiff"] as const;
export const SUPPORTED_MEDIA_EXTENSIONS = [
  ...SUPPORTED_IMPORT_EXTENSIONS,
  ...SUPPORTED_VIDEO_EXTENSIONS,
  ...SUPPORTED_AUDIO_EXTENSIONS,
] as const;
export const SUPPORTED_IMAGE_FORMATS_LABEL = "PNG, JPG, WEBP, GIF, HEIC, AVIF, TIFF, or BMP";
export const UNSUPPORTED_VIDEO_FORMAT_MESSAGE =
  "Exec can't read this video format. Convert it to MP4 or MOV and add it again.";

const HASH = /^[0-9a-f]{40}$/;
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const VIDEO_EXTENSIONS = new Set<string>(SUPPORTED_VIDEO_EXTENSIONS);
const AUDIO_EXTENSIONS = new Set<string>(SUPPORTED_AUDIO_EXTENSIONS);
const SOURCES = new Set<MediaSource>(["imported", "generated", "derived"]);
const ROTATIONS = new Set([0, 90, 180, 270]);
const TEXT_MAX = 256;

export function isMediaHash(value: unknown): value is string {
  return typeof value === "string" && HASH.test(value);
}

export function maxBytesForMediaKind(kind: MediaKind): number {
  switch (kind) {
    case "image":
      return NATIVE_FILE_MAX_BYTES;
    case "audio":
      return NATIVE_AUDIO_MAX_BYTES;
    case "video":
      return NATIVE_VIDEO_MAX_BYTES;
  }
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= TEXT_MAX ? value : null;
const integer = (value: unknown, min: number, max: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;

function parseKind(raw: unknown): MediaKind | null {
  if (raw === undefined) return "image";
  if (raw === "image" || raw === "video" || raw === "audio") return raw;
  return null;
}

function extMatchesKind(ext: string, kind: MediaKind): boolean {
  switch (kind) {
    case "image":
      return IMAGE_EXTENSIONS.has(ext);
    case "video":
      return VIDEO_EXTENSIONS.has(ext);
    case "audio":
      return AUDIO_EXTENSIONS.has(ext);
  }
}

function parseOptionalFields(entry: Y.Map<unknown>): Partial<MediaRecordSnapshot> | null {
  const extra: {
    durationMs?: number;
    fps?: number;
    hasAudio?: boolean;
    codec?: string;
    rotation?: number;
    vfr?: boolean;
    bitrateKbps?: number;
  } = {};

  const durationMs = entry.get("durationMs");
  if (durationMs !== undefined) {
    const parsed = integer(durationMs, 0, Number.MAX_SAFE_INTEGER);
    if (parsed === null) return null;
    extra.durationMs = parsed;
  }
  const fps = entry.get("fps");
  if (fps !== undefined) {
    if (typeof fps !== "number" || !Number.isFinite(fps) || fps <= 0) return null;
    extra.fps = fps;
  }
  const hasAudio = entry.get("hasAudio");
  if (hasAudio !== undefined) {
    if (typeof hasAudio !== "boolean") return null;
    extra.hasAudio = hasAudio;
  }
  const codec = entry.get("codec");
  if (codec !== undefined) {
    const parsed = text(codec);
    if (!parsed) return null;
    extra.codec = parsed;
  }
  const rotation = entry.get("rotation");
  if (rotation !== undefined) {
    if (typeof rotation !== "number" || !ROTATIONS.has(rotation)) return null;
    extra.rotation = rotation;
  }
  const vfr = entry.get("vfr");
  if (vfr !== undefined) {
    if (typeof vfr !== "boolean") return null;
    extra.vfr = vfr;
  }
  const bitrateKbps = entry.get("bitrateKbps");
  if (bitrateKbps !== undefined) {
    const parsed = integer(bitrateKbps, 0, Number.MAX_SAFE_INTEGER);
    if (parsed === null) return null;
    extra.bitrateKbps = parsed;
  }
  return extra;
}

/**
 * A validated immutable copy of one replica media record. Absent `kind` defaults to `'image'` so
 * older documents load unchanged. Any field outside the per-kind native limits returns undefined.
 */
export function snapshotMediaRecord(
  hash: string,
  entry: Y.Map<unknown> | undefined,
): MediaRecordSnapshot | undefined {
  if (!entry || !isMediaHash(hash) || entry.get("hash") !== hash) return undefined;
  const kind = parseKind(entry.get("kind"));
  if (!kind) return undefined;
  const ext = text(entry.get("ext"));
  const mime = text(entry.get("mime"));
  const rawSource = text(entry.get("source"));
  const bytes = integer(entry.get("bytes"), 1, maxBytesForMediaKind(kind));
  if (!ext || !extMatchesKind(ext, kind) || !mime || !rawSource || !SOURCES.has(rawSource as MediaSource)) {
    return undefined;
  }
  if (bytes === null) return undefined;

  let width = 0;
  let height = 0;
  if (kind === "audio") {
    const rawWidth = entry.get("width");
    const rawHeight = entry.get("height");
    if ((rawWidth !== undefined && rawWidth !== 0) || (rawHeight !== undefined && rawHeight !== 0)) {
      return undefined;
    }
  } else {
    const parsedWidth = integer(entry.get("width"), 1, NATIVE_DIMENSION_MAX);
    const parsedHeight = integer(entry.get("height"), 1, NATIVE_DIMENSION_MAX);
    if (parsedWidth === null || parsedHeight === null) return undefined;
    if (kind === "image" && parsedWidth * parsedHeight > NATIVE_IMAGE_MAX_PIXELS) return undefined;
    width = parsedWidth;
    height = parsedHeight;
  }

  const extra = parseOptionalFields(entry);
  if (!extra) return undefined;

  return Object.freeze({
    kind,
    hash,
    ext,
    mime,
    bytes,
    width,
    height,
    source: rawSource as MediaSource,
    ...extra,
  });
}

/** Two snapshots are the same record only when every field is equal. */
export function sameRecord(a: MediaRecordSnapshot | undefined, b: MediaRecordSnapshot | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.kind === b.kind &&
    a.hash === b.hash &&
    a.ext === b.ext &&
    a.mime === b.mime &&
    a.bytes === b.bytes &&
    a.width === b.width &&
    a.height === b.height &&
    a.source === b.source &&
    a.durationMs === b.durationMs &&
    a.fps === b.fps &&
    a.hasAudio === b.hasAudio &&
    a.codec === b.codec &&
    a.rotation === b.rotation &&
    a.vfr === b.vfr &&
    a.bitrateKbps === b.bitrateKbps
  );
}
