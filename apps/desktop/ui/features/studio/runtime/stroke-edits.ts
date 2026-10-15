import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode, Stroke } from "@exec-studio/scene-graph";
import { updateAlign } from "@exec-studio/input/controls/stroke/sides";
import { createStrokeGeometryActions } from "@exec-studio/input/controls/stroke/geometry";
import { selectedNodes } from "../model/selection.js";
/** The selection when EVERY node has a stroke (the upstream `advancedActive` rule), else an empty list. */
export function strokedNodes(editor: Editor): SceneNode[] {
  const nodes = selectedNodes(editor);
  return nodes.length > 0 && nodes.every((node) => node.strokes.length > 0) ? nodes : [];
}
/** Apply a helper-produced patch to the first stroke of every selected node: one recorded step. */
export function patchFirstStroke(
  editor: Editor,
  getCanEdit: () => boolean,
  patch: (stroke: Stroke) => Partial<Stroke>,
  label: string,
): boolean {
  if (!getCanEdit()) return false;
  const nodes = strokedNodes(editor);
  if (!nodes.length) return false;
  editor.undo.runBatch(label, () => {
    for (const target of nodes) {
      const node = editor.graph.getNode(target.id);
      const first = node?.strokes[0];
      if (!node || !first) continue;
      const strokes = structuredClone(node.strokes);
      strokes[0] = { ...first, ...patch(first) };
      editor.updateNodeWithUndo(node.id, { strokes }, label);
    }
  });
  return true;
}
/** Stroke alignment through the copied `updateAlign`, one step across the selection. */
export function setStrokeAlign(
  editor: Editor,
  getCanEdit: () => boolean,
  align: Stroke["align"],
): boolean {
  if (!getCanEdit()) return false;
  const nodes = strokedNodes(editor);
  if (!nodes.length) return false;
  editor.undo.runBatch("Change stroke align", () => {
    for (const target of nodes) updateAlign(editor, align, editor.graph.getNode(target.id) ?? null);
  });
  return true;
}
/** Cap/join/miter actions over the CURRENT stroked selection (a fresh object per discrete call). */
export function geometryActions(editor: Editor, getCanEdit: () => boolean) {
  if (!getCanEdit()) return null;
  const nodes = strokedNodes(editor);
  return nodes.length ? createStrokeGeometryActions(editor, { value: nodes }) : null;
}
