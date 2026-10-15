import type { Effect } from "@exec-studio/scene-graph";
import { DEFAULT_SHADOW_COLOR } from "@exec-studio/core/constants";
import { isShadow } from "@exec-studio/input/controls/effects/type-rule";
/** Contracts 3.4 public effect types; LAYER_BLUR is not offered by the public contract. */
export const EFFECT_OPTIONS: readonly { value: Effect["type"]; label: string }[] = [
  { value: "DROP_SHADOW", label: "Drop shadow" },
  { value: "INNER_SHADOW", label: "Inner shadow" },
  { value: "FOREGROUND_BLUR", label: "Foreground blur" },
  { value: "BACKGROUND_BLUR", label: "Background blur" },
];
/** The approved copied predicate; not retyped here. */
export { isShadow };
export function effectLabel(type: Effect["type"]): string {
  return (
    EFFECT_OPTIONS.find((option) => option.value === type)?.label ??
    type.toLowerCase().replaceAll("_", " ")
  );
}
/**
 * A new effect with the contracted defaults (contracts 3.4: offset 0/4, radius 4,
 * spread 0; shadows only carry an offset and spread).
 */
export function newEffect(type: Effect["type"]): Effect {
  const shadow = isShadow(type);
  return {
    type,
    color: structuredClone(DEFAULT_SHADOW_COLOR),
    offset: { x: 0, y: shadow ? 4 : 0 },
    radius: 4,
    spread: 0,
    visible: true,
  };
}
