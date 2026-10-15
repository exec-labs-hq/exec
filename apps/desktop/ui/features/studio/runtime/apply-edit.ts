import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode } from "@exec-studio/scene-graph";
/**
 * One recorded undo step applying the same changes to every node. The current
 * session edit authority is read synchronously here, not from a React snapshot;
 * a false answer applies nothing and reports it.
 */
export function applyToNodes(
  editor: Editor,
  getCanEdit: () => boolean,
  nodes: readonly SceneNode[],
  changes: Partial<SceneNode>,
  label: string,
): boolean {
  if (!getCanEdit()) return false;
  editor.undo.runBatch(label, () => {
    for (const node of nodes) editor.updateNodeWithUndo(node.id, changes, label);
  });
  return true;
}
