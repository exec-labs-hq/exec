import type * as Y from "yjs";
import type { MediaRecordSnapshot } from "./media-contracts.js";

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
export const SUPPORTED_IMAGE_FORMATS_LABEL = "PNG, JPG, WEBP, GIF, HEIC, AVIF, TIFF, or BMP";

const HASH = /^[0-9a-f]{40}$/;
const EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const SOURCES = new Set(["imported", "generated"]);
const TEXT_MAX = 256;

export function isMediaHash(value: unknown): value is string {
  return typeof value === "string" && HASH.test(value);
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= TEXT_MAX ? value : null;
const integer = (value: unknown, min: number, max: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;

/**
 * A validated immutable copy of one replica media record. Any field outside the native limits
 * returns undefined, so a malformed record never reaches a request. A valid native file up to
 * 100 MiB and 64 MP is always accepted; nothing here is a per-file eligibility policy.
 */
export function snapshotMediaRecord(
  hash: string,
  entry: Y.Map<unknown> | undefined,
): MediaRecordSnapshot | undefined {
  if (!entry || !isMediaHash(hash) || entry.get("hash") !== hash) return undefined;
  const ext = text(entry.get("ext"));
  const mime = text(entry.get("mime"));
  const source = text(entry.get("source"));
  const bytes = integer(entry.get("bytes"), 1, NATIVE_FILE_MAX_BYTES);
  const width = integer(entry.get("width"), 1, NATIVE_DIMENSION_MAX);
  const height = integer(entry.get("height"), 1, NATIVE_DIMENSION_MAX);
  if (!ext || !EXTENSIONS.has(ext) || !mime || !source || !SOURCES.has(source)) return undefined;
  if (bytes === null || width === null || height === null) return undefined;
  if (width * height > NATIVE_IMAGE_MAX_PIXELS) return undefined;
  return Object.freeze({ hash, ext, mime, bytes, width, height, source });
}

/** Two snapshots are the same record only when every field is equal. */
export function sameRecord(a: MediaRecordSnapshot | undefined, b: MediaRecordSnapshot | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.hash === b.hash &&
    a.ext === b.ext &&
    a.mime === b.mime &&
    a.bytes === b.bytes &&
    a.width === b.width &&
    a.height === b.height &&
    a.source === b.source
  );
}
