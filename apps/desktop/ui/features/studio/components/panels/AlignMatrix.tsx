import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode } from "@exec-studio/scene-graph";
import {
  ALIGN_HORIZONTAL,
  ALIGN_VERTICAL,
  type AlignCell,
} from "@exec-studio/input/controls/layout/align-cells";
import { applyToNodes } from "../../runtime/apply-edit.js";
import { shared } from "../../model/selection.js";
/** The 3x3 auto layout alignment matrix. The cell tables are the approved copied helper data. */
export function AlignMatrix({
  editor,
  nodes,
  getCanEdit,
}: {
  editor: Editor;
  nodes: readonly SceneNode[];
  getCanEdit: () => boolean;
}) {
  const mode = shared(nodes, (node) => node.layoutMode);
  if (mode !== "HORIZONTAL" && mode !== "VERTICAL") return null;
  const cells = mode === "HORIZONTAL" ? ALIGN_HORIZONTAL : ALIGN_VERTICAL;
  const primary = shared(nodes, (node) => node.primaryAxisAlign);
  const counter = shared(nodes, (node) => node.counterAxisAlign);
  const can = getCanEdit();
  const choose = (cell: AlignCell) =>
    applyToNodes(
      editor,
      getCanEdit,
      nodes,
      { primaryAxisAlign: cell.primary, counterAxisAlign: cell.counter },
      "Change alignment",
    );
  return (
    <div
      role="radiogroup"
      aria-label="Alignment"
      className="grid w-fit grid-cols-3 gap-0.5 rounded-sm bg-muted p-0.5"
    >
      {cells.map((cell) => {
        const on = cell.primary === primary && cell.counter === counter;
        return (
          <button
            key={`${cell.primary}:${cell.counter}`}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={`Align ${cell.primary.toLowerCase()} ${cell.counter.toLowerCase()}`}
            title={`Align ${cell.primary.toLowerCase()}`}
            disabled={!can}
            onClick={() => choose(cell)}
            className="grid size-6 place-items-center rounded-compact-control transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40"
          >
            <span
              className={`size-1.5 rounded-pill ${on ? "bg-foreground" : "bg-muted-foreground"}`}
            />
          </button>
        );
      })}
    </div>
  );
}
