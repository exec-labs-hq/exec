import * as v from "valibot";
import { MAX_MEDIA_DIMENSION, MAX_MEDIA_FILE_BYTES } from "./media-limits";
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
export const params = v.strictObject({
  resolution: v.optional(text),
  aspect_ratio: v.optional(text),
  quality: v.optional(text),
  seed: v.optional(v.pipe(finite, v.integer())),
});
export const generationRequest = v.strictObject({
  prompt: v.pipe(v.string(), v.minLength(1), v.maxLength(4000)),
  count: v.optional(count, 1),
  model: v.optional(text),
  params: v.optional(params),
  refs: v.optional(v.pipe(v.array(id), v.maxLength(4)), []),
  mode: v.optional(v.picklist(["create", "edit"]), "create"),
  target: v.optional(id),
  near: v.optional(id),
  group: v.optional(id),
  at: v.optional(v.strictObject({ x: finite, y: finite })),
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
  v.strictObject({ kind: v.literal("image_settings"), model: text, params }),
]);
export type GenerationRequest = v.InferOutput<typeof generationRequest>;
