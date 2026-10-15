import {
  FONT_WEIGHT_NAMES,
  parseFontStyle,
  weightToStyle,
} from "@exec-studio/scene-graph";
import type { StudioFontFamily } from "../../../platform/tauri/studio/contracts.js";
export interface StyleChoice {
  /** `weight:italic`, unique per choice. */
  key: string;
  label: string;
  weight: number;
  italic: boolean;
}
export const styleKey = (weight: number, italic: boolean) =>
  `${Math.round(weight / 100) * 100}:${italic ? "i" : "n"}`;
/** The engine's own face name for a weight/italic pair (what the renderer asks the loader for). */
export const engineStyle = (weight: number, italic: boolean) =>
  weightToStyle(weight, italic);
const choice = (weight: number, italic: boolean): StyleChoice => ({
  key: styleKey(weight, italic),
  label: italic
    ? `${FONT_WEIGHT_NAMES[Math.round(weight / 100) * 100] ?? "Regular"} Italic`
    : (FONT_WEIGHT_NAMES[Math.round(weight / 100) * 100] ?? "Regular"),
  weight,
  italic,
});
/**
 * The styles to offer for a family: its catalog faces reduced to distinct
 * weight/italic pairs through the copied `parseFontStyle`, or the nine standard
 * weights when the family is not in the native catalog (bundled/default fonts).
 */
export function styleChoices(
  family: StudioFontFamily | undefined,
): StyleChoice[] {
  if (!family || family.styles.length === 0) {
    return Object.keys(FONT_WEIGHT_NAMES).map((weight) =>
      choice(Number(weight), false),
    );
  }
  const seen = new Map<string, StyleChoice>();
  for (const face of family.styles) {
    const { weight, italic } = parseFontStyle(face.name);
    const next = choice(weight, italic);
    if (!seen.has(next.key)) seen.set(next.key, next);
  }
  return [...seen.values()].sort(
    (a, b) => a.weight - b.weight || Number(a.italic) - Number(b.italic),
  );
}
