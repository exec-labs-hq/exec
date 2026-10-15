import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode } from "@exec-studio/scene-graph";
import { dashState, setDash, setGap, toggleDash } from "@exec-studio/input/controls/stroke/sides";
import { patchFirstStroke } from "../../runtime/stroke-edits.js";
import { CommitNumber } from "./CommitNumber.js";
/** Dash toggle plus dash and gap lengths of the first stroke, through the copied dash helpers. */
export function StrokeDash({
  editor,
  nodes,
  getCanEdit,
}: {
  editor: Editor;
  nodes: readonly SceneNode[];
  getCanEdit: () => boolean;
}) {
  const [lead] = nodes;
  const state = dashState(lead?.strokes[0]);
  const can = getCanEdit();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2 type-caption">
        <input
          type="checkbox"
          aria-label="Dashed stroke"
          checked={state.on}
          disabled={!can}
          onChange={() => patchFirstStroke(editor, getCanEdit, toggleDash, "Toggle stroke dash")}
        />
        Dashed
      </label>
      {state.on && (
        <>
          <CommitNumber
            label="Stroke dash"
            value={state.dash}
            min={1}
            getCanEdit={getCanEdit}
            onCommit={(value) =>
              patchFirstStroke(editor, getCanEdit, (stroke) => setDash(stroke, value), "Change stroke dash")
            }
          />
          <CommitNumber
            label="Stroke gap"
            value={state.gap}
            min={1}
            getCanEdit={getCanEdit}
            onCommit={(value) =>
              patchFirstStroke(editor, getCanEdit, (stroke) => setGap(stroke, value), "Change stroke gap")
            }
          />
        </>
      )}
    </div>
  );
}
