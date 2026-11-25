import type { MediaKind } from "@exec-studio/project";

/** Shared media and exchange limits across Studio Host admission, storage, and export. */
export const MAX_MEDIA_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_IMAGE_FILE_BYTES = MAX_MEDIA_FILE_BYTES;
export const MAX_AUDIO_FILE_BYTES = 512 * 1024 * 1024;
export const MAX_VIDEO_FILE_BYTES = 8 * 1024 * 1024 * 1024;
export const MAX_MEDIA_PIXELS = 64_000_000;
export const MAX_MEDIA_DIMENSION = 16_384;
export const MAX_HOST_IMAGE_CACHE_BYTES = 300 * 1024 * 1024;
export const MAX_FIG_BYTES = 256 * 1024 * 1024;
export const MAX_CLIPBOARD_BYTES = 256 * 1024 * 1024;
/** Base64 + JSON envelope ceiling so 256 MiB `.fig` and clipboard payloads cross `BlobExchange`. */
export const MAX_EXCHANGE_BYTES = 360 * 1024 * 1024;
export const MAX_CLIPBOARD_DECODED_BYTES = 192 * 1024 * 1024;

export function maxMediaBytesForKind(kind: MediaKind): number {
  switch (kind) {
    case "image":
      return MAX_IMAGE_FILE_BYTES;
    case "audio":
      return MAX_AUDIO_FILE_BYTES;
    case "video":
      return MAX_VIDEO_FILE_BYTES;
  }
}
