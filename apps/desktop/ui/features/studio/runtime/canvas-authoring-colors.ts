import { colorToHex, parseDisplayableColor } from '@exec-studio/scene-graph/color';
import { BLACK, WHITE } from '@exec-studio/scene-graph/constants';

/** Resolve actual paint colors when creating a document layer. They remain stable across themes. */
export function canvasAuthoringColors(owner: HTMLElement | null) {
  const computed = owner?.ownerDocument.defaultView?.getComputedStyle(owner);
  const from = (token: string, fallback: typeof BLACK) =>
    colorToHex(parseDisplayableColor(computed?.getPropertyValue(token).trim() ?? '') ?? fallback);
  return {
    stroke: from('--border-strong', BLACK),
    fill: from('--card', WHITE),
    label: from('--foreground', BLACK),
    muted: from('--muted-foreground', BLACK),
    accent: from('--primary', BLACK),
  };
}

export type CanvasAuthoringColors = ReturnType<typeof canvasAuthoringColors>;
