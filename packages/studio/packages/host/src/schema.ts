import * as v from "valibot";
import { MAX_MEDIA_DIMENSION, MAX_MEDIA_FILE_BYTES } from "./media-limits";
import {
  generationRequest,
  imageParams,
  mediaParams,
  mediaSettingsKind,
  type GenerationOutput,
  type GenerationRequest,
  type MediaSettingsKind,
} from "./generation-schema";
export {
  generationRequest,
  imageParams as params,
  mediaParams,
  mediaSettingsKind,
  type GenerationOutput,
  type GenerationRequest,
  type MediaSettingsKind,
};
export const text = v.pipe(v.string(), v.minLength(1), v.maxLength(256));
export const id = v.pipe(v.string(), v.minLength(1), v.maxLength(128));
export const actor = v.pipe(
  v.string(),
  v.regex(/^(?:person|agent|system):[A-Za-z0-9_:.-]{1,128}$/),
);
export const count = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(1),
  v.maxValue(4),
);
export const finite = v.pipe(v.number(), v.finite());
export const positive = v.pipe(finite, v.minValue(0.0001));
export const hash = v.pipe(v.string(), v.regex(/^[a-f0-9]{40}$/));
export const ext = v.picklist(["png", "jpg", "jpeg", "webp", "gif"]);
export const bytes = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(MAX_MEDIA_FILE_BYTES),
);
export const dimension = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(1),
  v.maxValue(MAX_MEDIA_DIMENSION),
);
export const point = v.strictObject({ x: finite, y: finite });
export const rect = v.pipe(v.strictObject({
  x: finite,
  y: finite,
  width: positive,
  height: positive,
}), v.check(value => Number.isFinite(value.x + value.width)
  && Number.isFinite(value.y + value.height), "Rectangle extent is invalid."));
export const origin = v.strictObject({
  actor,
  runId: v.optional(id),
  label: text,
});
export const edit = v.variant("kind", [
  v.strictObject({ kind: v.literal("title"), title: text }),
  v.strictObject({ kind: v.literal("page_create"), name: text }),
  v.strictObject({ kind: v.literal("page_rename"), id, name: text }),
  v.strictObject({ kind: v.literal("page_delete"), id }),
  v.strictObject({
    kind: v.literal("page_order"),
    ids: v.pipe(v.array(id), v.minLength(1), v.maxLength(1000)),
  }),
  v.strictObject({ kind: v.literal("image_settings"), model: text, params: imageParams }),
  v.strictObject({
    kind: v.literal("media_settings"),
    mediaKind: mediaSettingsKind,
    model: text,
    params: mediaParams,
  }),
]);
