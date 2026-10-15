import type { Editor } from "@exec-studio/core/editor";
import type { Effect } from "@exec-studio/scene-graph";
import { updateType } from "@exec-studio/input/controls/effects/type-rule";
import { selectedNodes } from "../model/selection.js";
const LABEL = "Change effect type";
/**
 * Switch effect `index` of every selected node to `type` in ONE undo step. The copied `updateType`
 * assumes `node.effects[index]` exists, so the feature re-reads each node and requires that entry
 * to be present and current immediately before every call; nodes without it are skipped. The edit
 * authority is read synchronously. Returns false when nothing was changed.
 */
export function switchEffectType(
  editor: Editor,
  getCanEdit: () => boolean,
  index: number,
  type: Effect["type"],
): boolean {
  if (!getCanEdit()) return false;
  const targets = selectedNodes(editor).filter((node) => node.effects[index]);
  if (!targets.length) return false;
  let changed = false;
  editor.undo.runBatch(LABEL, () => {
    for (const target of targets) {
      const node = editor.graph.getNode(target.id);
      if (!node?.effects[index]) continue;
      updateType(
        (at, changes) => {
          const live = editor.graph.getNode(node.id);
          if (!live?.effects[at]) return;
          const list = structuredClone(live.effects);
          list[at] = { ...list[at]!, ...changes };
          editor.updateNodeWithUndo(live.id, { effects: list }, LABEL);
          changed = true;
        },
        node,
        index,
        type,
      );
    }
  });
  return changed;
}
