import * as v from "valibot";
import type { BlendMode, FillType } from "@exec-studio/scene-graph";

export const finite = v.pipe(v.number(), v.finite());
export const nonNegative = v.pipe(finite, v.minValue(0));
export const unit = v.pipe(finite, v.minValue(0), v.maxValue(1));
export const color = v.object({ r: unit, g: unit, b: unit, a: unit });
export const vector = v.object({ x: finite, y: finite });
export const matrix = v.object({
  m00: finite,
  m01: finite,
  m02: finite,
  m10: finite,
  m11: finite,
  m12: finite,
});
const blends = {
  NORMAL: true,
  DARKEN: true,
  MULTIPLY: true,
  COLOR_BURN: true,
  LIGHTEN: true,
  SCREEN: true,
  COLOR_DODGE: true,
  OVERLAY: true,
  SOFT_LIGHT: true,
  HARD_LIGHT: true,
  DIFFERENCE: true,
  EXCLUSION: true,
  HUE: true,
  SATURATION: true,
  COLOR: true,
  LUMINOSITY: true,
  PASS_THROUGH: true,
} satisfies Record<BlendMode, true>;
const paints = {
  SOLID: true,
  GRADIENT_LINEAR: true,
  GRADIENT_RADIAL: true,
  GRADIENT_ANGULAR: true,
  GRADIENT_DIAMOND: true,
  IMAGE: true,
  VIDEO: true,
  PATTERN: true,
  NOISE: true,
  CUSTOM: true,
} satisfies Record<FillType, true>;
export const blendMode = v.picklist(Object.keys(blends) as BlendMode[]);
const optional = v.optional;
const paintEntries = {
  type: v.picklist(Object.keys(paints) as FillType[]),
  color,
  opacity: unit,
  visible: v.boolean(),
  blendMode: optional(blendMode),
  gradientStops: optional(v.array(v.object({ position: unit, color }))),
  gradientTransform: optional(matrix),
  imageHash: optional(v.string()),
  imageScaleMode: optional(v.picklist(["FILL", "FIT", "CROP", "TILE"])),
  imageTransform: optional(matrix),
  sourceNodeId: optional(v.string()),
  scale: optional(finite),
  spacing: optional(finite),
  patternSpacing: optional(vector),
  noiseSize: optional(vector),
  density: optional(finite),
  patternTileType: optional(
    v.picklist(["RECTANGULAR", "HORIZONTAL_HEXAGONAL", "VERTICAL_HEXAGONAL"]),
  ),
  verticalAlignment: optional(v.picklist(["START", "CENTER", "END"])),
  horizontalAlignment: optional(v.picklist(["START", "CENTER", "END"])),
  noiseType: optional(v.picklist(["MULTITONE", "MONOTONE", "DUOTONE"])),
  customEffectId: optional(v.string()),
};
export const fill = v.object(paintEntries);
export const strokeCap = v.picklist([
  "NONE",
  "ROUND",
  "SQUARE",
  "ARROW_LINES",
  "ARROW_EQUILATERAL",
]);
export const strokeJoin = v.picklist(["MITER", "BEVEL", "ROUND"]);
export const strokeAlign = v.picklist(["INSIDE", "CENTER", "OUTSIDE"]);
export const stroke = v.object({
  ...paintEntries,
  weight: nonNegative,
  align: strokeAlign,
  cap: optional(strokeCap),
  join: optional(strokeJoin),
  dashPattern: optional(v.array(nonNegative)),
});
export const effect = v.object({
  type: v.picklist([
    "DROP_SHADOW",
    "INNER_SHADOW",
    "LAYER_BLUR",
    "BACKGROUND_BLUR",
    "FOREGROUND_BLUR",
  ]),
  color,
  offset: vector,
  radius: nonNegative,
  spread: finite,
  visible: v.boolean(),
  blendMode: optional(blendMode),
  showShadowBehindNode: optional(v.boolean()),
});
