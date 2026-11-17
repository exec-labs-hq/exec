/** Shared media and exchange limits across Studio Host admission, storage, and export. */
export const MAX_MEDIA_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_MEDIA_PIXELS = 64_000_000;
export const MAX_MEDIA_DIMENSION = 16_384;
export const MAX_HOST_IMAGE_CACHE_BYTES = 300 * 1024 * 1024;
export const MAX_FIG_BYTES = 256 * 1024 * 1024;
export const MAX_CLIPBOARD_BYTES = 256 * 1024 * 1024;
/** Base64 + JSON envelope ceiling so 256 MiB `.fig` and clipboard payloads cross `BlobExchange`. */
export const MAX_EXCHANGE_BYTES = 360 * 1024 * 1024;
export const MAX_CLIPBOARD_DECODED_BYTES = 192 * 1024 * 1024;
