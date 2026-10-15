import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode } from "@exec-studio/scene-graph";
import {
  BORDER_SIDES,
  SIDE_OPTIONS,
  borderWeight,
  createStrokeSideActions,
  currentSides,
  type StrokeSides as Sides,
} from "@exec-studio/input/controls/stroke/sides";
import { SIDE_LABELS } from "../../model/stroke-options.js";
import { CommitNumber } from "./CommitNumber.js";
import { InspectorSelect } from "./InspectorSelect.js";
/**
 * Which sides carry the stroke, and their weights, for ONE selected stroked node (the upstream single-node rule).
 * The node is re-read and its stroke required present at each edit; edit authority is read synchronously.
 * The copied side actions close a side menu through a `{ value: boolean }` handle; this select owns no menu,
 * so the handle is a plain closed value with no consumer.
 */
export function StrokeSides({
  editor,
  node,
  getCanEdit,
}: {
  editor: Editor;
  node: SceneNode;
  getCanEdit: () => boolean;
}) {
  const sides = currentSides(node);
  const act = <T,>(run: (live: SceneNode, actions: ReturnType<typeof createStrokeSideActions>) => T) => {
    if (!getCanEdit()) return;
    const live = editor.graph.getNode(node.id);
    if (!live || live.strokes.length === 0) return;
    run(live, createStrokeSideActions(editor, { value: false }));
  };
  return (
    <div className="space-y-1">
      <InspectorSelect
        label="Stroke sides"
        className="w-full"
        value={sides}
        disabled={!getCanEdit()}
        options={SIDE_OPTIONS}
        onChange={(next: Sides) => act((live, actions) => actions.selectSide(next, live))}
      />
      {sides !== "ALL" && (
        <div className="grid grid-cols-2 gap-1">
          {BORDER_SIDES.map((side) => (
            <CommitNumber
              key={side}
              label={`${SIDE_LABELS[side]} stroke weight`}
              className="w-full"
              value={borderWeight(node, side)}
              min={0}
              getCanEdit={getCanEdit}
              onCommit={(value) =>
                act((live, actions) => actions.updateBorderWeight(side, value, live))
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
