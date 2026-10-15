import * as v from "valibot";
import { id, text } from "./schema";

const path = v.pipe(v.string(), v.minLength(1), v.maxLength(4096));
export const fontManifest = v.strictObject({
  families: v.pipe(
    v.array(v.strictObject({ family: text, styles: v.array(text) })),
    v.maxLength(10000),
  ),
  files: v.pipe(
    v.array(
      v.strictObject({
        fontId: id,
        file: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_.-]+$/)),
        family: text,
        style: text,
        faceIndex: v.literal(0),
      }),
    ),
    v.maxLength(20000),
  ),
});
export const manifestMarker = v.strictObject({
  file: v.pipe(
    v.string(),
    v.regex(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    ),
  ),
  bytes: v.pipe(
    v.number(),
    v.integer(),
    v.minValue(1),
    v.maxValue(128 * 1024 * 1024),
  ),
  sha256: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
});
export const fontSet = v.union([
  v.strictObject({ fontDir: path, ...fontManifest.entries }),
  v.strictObject({ fontDir: path, manifest: manifestMarker }),
]);
export type FontManifest = v.InferOutput<typeof fontManifest>;
export type FontSetArgs = v.InferOutput<typeof fontSet>;
export type ManifestMarker = v.InferOutput<typeof manifestMarker>;
