import type { Editor } from "@exec-studio/core/editor";
import type { Stroke } from "@exec-studio/scene-graph";
import { currentAlign } from "@exec-studio/input/controls/stroke/sides";
import { ALIGN_OPTIONS } from "../../model/stroke-options.js";
import { shared } from "../../model/selection.js";
import { setStrokeAlign, strokedNodes } from "../../runtime/stroke-edits.js";
import { InspectorSelect } from "./InspectorSelect.js";
import { StrokeDash } from "./StrokeDash.js";
import { StrokeGeometry } from "./StrokeGeometry.js";
import { StrokeSides } from "./StrokeSides.js";
/**
 * Stroke alignment, per-side weights, dash/gap, cap, join and miter limit. Shown only when every selected
 * node has a stroke. The body is keyed by the selected ids so a selection change remounts it and its
 * scrub/draft state; each control reads edit authority synchronously.
 */
export function InspectorStrokeOptions({
  editor,
  getCanEdit,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
}) {
  const nodes = strokedNodes(editor);
  const [lead] = nodes;
  if (!lead) return null;
  const align = shared(nodes, (node) => currentAlign(node));
  return (
    <section
      key={nodes.map((node) => node.id).join("\0")}
      aria-label="Stroke options"
      className="space-y-2 px-3 pb-3"
    >
      <InspectorSelect
        label="Stroke align"
        className="w-full"
        value={align ?? ""}
        mixed={align === null}
        disabled={!getCanEdit()}
        options={ALIGN_OPTIONS}
        onChange={(next: Stroke["align"]) => setStrokeAlign(editor, getCanEdit, next)}
      />
      {nodes.length === 1 && <StrokeSides editor={editor} node={lead} getCanEdit={getCanEdit} />}
      <StrokeDash editor={editor} nodes={nodes} getCanEdit={getCanEdit} />
      <StrokeGeometry editor={editor} nodes={nodes} getCanEdit={getCanEdit} />
    </section>
  );
}
