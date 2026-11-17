import {
  MAX_CLIPBOARD_BYTES,
  MAX_CLIPBOARD_DECODED_BYTES,
  MAX_MEDIA_FILE_BYTES,
} from "../media-limits";

/** Contracts 8.5.1 limits. One 256 MiB ceiling bounds every clipboard payload. */
export const CLIPBOARD_BYTES = MAX_CLIPBOARD_BYTES;
export const CLIPBOARD_DECODED_BYTES = MAX_CLIPBOARD_DECODED_BYTES;
export const CLIPBOARD_NODE_IDS = 1000;
export const CLIPBOARD_CHANGED_NODES = 10_000;
export const CLIPBOARD_IMAGES = 64;
export const CLIPBOARD_IMAGE_BYTES = MAX_MEDIA_FILE_BYTES;
export const CLIPBOARD_ZSTD_WINDOW_LOG = 28;
