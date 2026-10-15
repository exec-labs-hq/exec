import * as v from "valibot";
import { color, finite, hasFields, nonnegative, unit } from "./primitives";

export const fill = v.pipe(
  v.strictObject({
    color,
    color_end: v.optional(color),
    gradient: v.optional(
      v.picklist(["top-bottom", "bottom-top", "left-right", "right-left"]),
    ),
  }),
  v.check(
    (value) =>
      (value.color_end !== undefined) === (value.gradient !== undefined),
    "A gradient requires both direction and end color",
  ),
);
export const stroke = v.strictObject({
  color,
  weight: v.optional(v.pipe(finite, v.minValue(0.1)), 1),
  align: v.optional(v.picklist(["INSIDE", "CENTER", "OUTSIDE"]), "INSIDE"),
});
export const effect = v.strictObject({
  type: v.picklist([
    "DROP_SHADOW",
    "INNER_SHADOW",
    "FOREGROUND_BLUR",
    "BACKGROUND_BLUR",
  ]),
  color: v.optional(color),
  offset_x: v.optional(finite, 0),
  offset_y: v.optional(finite, 4),
  radius: v.optional(nonnegative, 4),
  spread: v.optional(finite, 0),
});
export const radius = v.union([
  nonnegative,
  v.pipe(
    v.strictObject({
      radius: v.optional(nonnegative),
      top_left: v.optional(nonnegative),
      top_right: v.optional(nonnegative),
      bottom_right: v.optional(nonnegative),
      bottom_left: v.optional(nonnegative),
    }),
    v.check(hasFields, "Provide a corner radius"),
  ),
]);
export const paintEntries = {
  fills: v.optional(v.pipe(v.array(fill), v.maxLength(100))),
  strokes: v.optional(v.pipe(v.array(stroke), v.maxLength(100))),
  effects: v.optional(v.pipe(v.array(effect), v.maxLength(100))),
  radius: v.optional(radius),
  opacity: v.optional(unit),
};
