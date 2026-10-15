import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode } from "@exec-studio/scene-graph";
/** The selected nodes that still exist, in selection order. */
export function selectedNodes(editor: Editor): SceneNode[] {
  return [...editor.state.selectedIds]
    .map((id) => editor.graph.getNode(id))
    .filter((node): node is SceneNode => !!node);
}
/** The value every node agrees on, or `null` when they differ or nothing is selected. */
export function shared<T>(
  nodes: readonly SceneNode[],
  read: (node: SceneNode) => T,
): T | null {
  const first = nodes[0];
  if (!first) return null;
  const value = read(first);
  return nodes.every((node) => read(node) === value) ? value : null;
}
