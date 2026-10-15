import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode } from "@exec-studio/scene-graph";
import { applyToNodes } from "../../runtime/apply-edit.js";
import { selectedNodes, shared } from "../../model/selection.js";
import { InspectorSelect } from "./InspectorSelect.js";
import { NumberScrubField } from "./NumberScrubField.js";
import { SizeAxisField } from "./SizeAxisField.js";
import { SectionTitle } from "./SectionTitle.js";
const ALIGN_SELF = [
  { value: "AUTO", label: "Auto" },
  { value: "MIN", label: "Start" },
  { value: "CENTER", label: "Center" },
  { value: "MAX", label: "End" },
  { value: "STRETCH", label: "Stretch" },
  { value: "BASELINE", label: "Baseline" },
] as const;
/** Layout: Fixed/Hug/Fill sizes, clip, radius, opacity and, inside auto layout, child placement. */
export function InspectorLayout({
  editor,
  getCanEdit,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
}) {
  const nodes = selectedNodes(editor);
  if (!nodes.length) return null;
  const set = (changes: Partial<SceneNode>, label: string) =>
    applyToNodes(editor, getCanEdit, nodes, changes, label);
  const inAutoLayout = nodes.every((node) => {
    const parent = node.parentId ? editor.graph.getNode(node.parentId) : undefined;
    return !!parent && parent.layoutMode !== "NONE";
  });
  const alignSelf = shared(nodes, (node) => node.layoutAlignSelf);
  return (
    <section className="space-y-2 border-t border-border p-3">
      <SectionTitle>Layout</SectionTitle>
      <div className="grid grid-cols-2 gap-2">
        <SizeAxisField editor={editor} axis="width" label="Width" getCanEdit={getCanEdit} />
        <SizeAxisField editor={editor} axis="height" label="Height" getCanEdit={getCanEdit} />
      </div>
      <label className="flex items-center gap-2 type-caption">
        <input
          type="checkbox"
          aria-label="Clip content"
          checked={nodes.every((node) => node.clipsContent)}
          disabled={!getCanEdit()}
          onChange={(event) =>
            set({ clipsContent: event.target.checked }, "Clip content")
          }
        />
        Clip content
      </label>
      <div className="grid grid-cols-2 gap-2">
        <NumberScrubField editor={editor} field="cornerRadius" label="Radius" getCanEdit={getCanEdit} />
        <NumberScrubField editor={editor} field="opacity" label="Opacity" getCanEdit={getCanEdit} />
      </div>
      {inAutoLayout && (
        <>
          <label className="flex items-center gap-2 type-caption">
            <input
              type="checkbox"
              aria-label="Absolute position"
              checked={nodes.every((node) => node.layoutPositioning === "ABSOLUTE")}
              disabled={!getCanEdit()}
              onChange={(event) =>
                set(
                  { layoutPositioning: event.target.checked ? "ABSOLUTE" : "AUTO" },
                  "Set positioning",
                )
              }
            />
            Absolute position
          </label>
          <InspectorSelect
            label="Align self"
            className="w-full"
            value={alignSelf ?? ""}
            mixed={alignSelf === null}
            disabled={!getCanEdit()}
            options={ALIGN_SELF}
            onChange={(value) => set({ layoutAlignSelf: value }, "Align self")}
          />
        </>
      )}
    </section>
  );
}
