import { useState, type RefObject } from 'react';
import type { Tool } from '@exec-studio/core/editor';
import type { SketchStyle } from '@exec-studio/core/sketch';
import { colorToHex, parseDisplayableColor } from '@exec-studio/scene-graph/color';

export function sketchTokenColor(owner: HTMLElement | null, token: string): string | undefined {
  const raw = owner?.ownerDocument.defaultView?.getComputedStyle(owner).getPropertyValue(token).trim();
  const color = raw ? parseDisplayableColor(raw) : null;
  return color ? colorToHex(color).toLowerCase() : undefined;
}

function usesInk(tool?: Tool) {
  return tool === 'DRAW' || tool === 'ARROW';
}

export function useCanvasDrawingStyle(pane: RefObject<HTMLElement | null>) {
  const [ink, setInk] = useState<SketchStyle>({});
  const [shapes, setShapes] = useState<SketchStyle>({});
  const [locked, setLocked] = useState(false);
  return {
    // A tool's color is authored paint, so it survives a different theme reopening the board.
    getStyle(tool?: Tool): SketchStyle {
      if (!usesInk(tool)) return shapes;
      const stroke = sketchTokenColor(pane.current, '--chart-harness-fallback');
      return stroke ? { stroke, ...ink } : ink;
    },
    locked,
    update(tool: Tool | undefined, patch: SketchStyle) {
      const setStyle = usesInk(tool) ? setInk : setShapes;
      setStyle(current => ({ ...current, ...patch }));
    },
    toggleLocked: () => setLocked(current => !current),
  };
}
