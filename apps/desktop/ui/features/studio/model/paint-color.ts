import { converter } from "culori";
import { normalizeColor } from "@exec-studio/scene-graph/color";
import type { Color } from "@exec-studio/scene-graph";
export type CanvasHsb = {
  hue: number;
  saturation: number;
  brightness: number;
  alpha: number;
};
const toHsv = converter("hsv");
const toRgb = converter("rgb");
export function colorHsb(color: Color): CanvasHsb {
  const hsv = toHsv({
    mode: "rgb",
    r: color.r,
    g: color.g,
    b: color.b,
    alpha: color.a,
  });
  return {
    hue: hsv.h ?? 0,
    saturation: hsv.s,
    brightness: hsv.v,
    alpha: color.a,
  };
}
export function colorFromHsb(hsb: CanvasHsb): Color {
  const rgb = toRgb({
    mode: "hsv",
    h: hsb.hue,
    s: hsb.saturation,
    v: hsb.brightness,
    alpha: hsb.alpha,
  });
  return normalizeColor({
    r: rgb.r,
    g: rgb.g,
    b: rgb.b,
    a: rgb.alpha ?? hsb.alpha,
  });
}
