import * as v from "valibot";
import { MAX_FIG_BYTES } from "./media-limits";

const base64 = (maximum: number) => v.pipe(
  v.string(),
  v.maxLength(maximum),
  v.check((value) => value.length % 4 === 0),
  v.regex(/^[A-Za-z0-9+/]*={0,2}$/),
);

// Sync payloads have their own budget, independent of the file-exchange envelope.
export const syncBase64 = base64(180 * 1024 * 1024);

// The final quartet can encode one, two or three bytes. Check decoded size
// before allocating a Buffer, including inputs with the same encoded length.
export const figBase64 = v.pipe(
  base64(Math.ceil(MAX_FIG_BYTES / 3) * 4),
  v.check((value) => {
    const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
    return (value.length / 4) * 3 - padding <= MAX_FIG_BYTES;
  }),
);
