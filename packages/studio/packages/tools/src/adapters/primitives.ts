import * as v from "valibot";
import { tryParseColor } from "@exec-studio/scene-graph/color";

const encoder = new TextEncoder();
export function boundedText(bytes: number, minimum = 0) {
  return v.pipe(
    v.string(),
    v.minLength(minimum),
    v.maxLength(bytes),
    v.check(
      (value) => encoder.encode(value).length <= bytes,
      "Text is too long",
    ),
  );
}
export const id = boundedText(512, 1);
export const name = boundedText(256, 1);
export const text = boundedText(1024 * 1024);
export const finite = v.pipe(v.number(), v.finite());
export const nonnegative = v.pipe(finite, v.minValue(0));
export const positive = v.pipe(finite, v.minValue(1));
export const unit = v.pipe(finite, v.minValue(0), v.maxValue(1));
export const color = v.pipe(
  boundedText(256, 1),
  v.check((value) => tryParseColor(value) !== null, "Color is invalid"),
);
export const direction = v.picklist(["AUTO", "LTR", "RTL"]);
export const sizing = v.picklist(["FIXED", "HUG", "FILL"]);
export const autoResize = v.picklist([
  "NONE",
  "WIDTH_AND_HEIGHT",
  "HEIGHT",
  "TRUNCATE",
]);
export function hasFields(value: Record<string, unknown>): boolean {
  return Object.values(value).some((item) => item !== undefined);
}
