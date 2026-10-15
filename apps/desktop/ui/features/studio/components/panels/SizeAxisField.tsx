import type { Editor } from "@exec-studio/core/editor";
import type { LayoutSizing } from "@exec-studio/scene-graph";
import { useSizeField } from "../../runtime/useSizeField.js";
import { InspectorSelect } from "./InspectorSelect.js";
import { ScrubInput } from "./ScrubInput.js";
const LABELS: Record<LayoutSizing, string> = {
  FIXED: "Fixed",
  HUG: "Hug",
  FILL: "Fill",
};
/** One axis: its size field plus Fixed/Hug/Fill when the node is auto layout or in one. */
export function SizeAxisField({
  editor,
  axis,
  label,
  getCanEdit,
}: {
  editor: Editor;
  axis: "width" | "height";
  label: string;
  getCanEdit: () => boolean;
}) {
  const model = useSizeField(editor, axis, getCanEdit);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <ScrubInput label={label} model={model} getCanEdit={getCanEdit} />
      {model.options.length > 0 && (
        <InspectorSelect
          label={`${label} sizing`}
          value={model.sizing === "MIXED" ? "" : model.sizing}
          mixed={model.sizing === "MIXED"}
          disabled={!getCanEdit()}
          options={model.options.map((value) => ({
            value,
            label: LABELS[value],
          }))}
          onChange={model.setSizing}
        />
      )}
    </div>
  );
}
