import type { Stroke, StrokeCap, StrokeJoin } from "@exec-studio/scene-graph";
/** Exec copy for the stroke choices; the values are the engine's (the algorithms live in the approved helpers). */
export const ALIGN_OPTIONS: readonly { value: Stroke["align"]; label: string }[] = [
  { value: "INSIDE", label: "Inside" },
  { value: "CENTER", label: "Center" },
  { value: "OUTSIDE", label: "Outside" },
];
export const CAP_OPTIONS: readonly { value: StrokeCap; label: string }[] = [
  { value: "NONE", label: "Butt" },
  { value: "ROUND", label: "Round" },
  { value: "SQUARE", label: "Square" },
  { value: "ARROW_LINES", label: "Arrow lines" },
  { value: "ARROW_EQUILATERAL", label: "Arrow" },
];
export const JOIN_OPTIONS: readonly { value: StrokeJoin; label: string }[] = [
  { value: "MITER", label: "Miter" },
  { value: "BEVEL", label: "Bevel" },
  { value: "ROUND", label: "Round" },
];
export const SIDE_LABELS = { top: "Top", right: "Right", bottom: "Bottom", left: "Left" } as const;
