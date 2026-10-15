import type { Editor } from "@exec-studio/core/editor";

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Pane-space rectangle of a node from the viewport; null when the node is gone. */
export function nodeScreenRect(editor: Editor, nodeId: string): ScreenRect | null {
  const node = editor.graph.getNode(nodeId);
  if (!node) return null;
  const { panX, panY, zoom } = editor.state;
  const origin = editor.graph.getAbsolutePosition(nodeId);
  return { x: origin.x * zoom + panX, y: origin.y * zoom + panY, width: node.width * zoom, height: node.height * zoom };
}

export const contains = (rect: ScreenRect, x: number, y: number) =>
  x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
