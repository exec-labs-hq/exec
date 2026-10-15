import type { Editor } from "@exec-studio/core/editor";
import type { LayoutMode, SceneNode } from "@exec-studio/scene-graph";
import { applyToNodes } from "../../runtime/apply-edit.js";
import { selectedNodes, shared } from "../../model/selection.js";
import { AlignMatrix } from "./AlignMatrix.js";
import { GridTracks } from "./GridTracks.js";
import { InspectorSelect } from "./InspectorSelect.js";
import { NumberScrubField } from "./NumberScrubField.js";
import { SectionTitle } from "./SectionTitle.js";
const MODES = [
  { value: "NONE", label: "None" },
  { value: "HORIZONTAL", label: "Horizontal" },
  { value: "VERTICAL", label: "Vertical" },
  { value: "GRID", label: "Grid" },
] as const;
const FLOW = [
  { value: "AUTO", label: "Automatic" },
  { value: "LTR", label: "Left to right" },
  { value: "RTL", label: "Right to left" },
] as const;
const PADDING = [
  ["paddingTop", "Top"],
  ["paddingRight", "Right"],
  ["paddingBottom", "Bottom"],
  ["paddingLeft", "Left"],
] as const;
/** Auto layout: direction/grid, flow, gap (fixed or auto), padding, wrap, 3x3 alignment, one grid's tracks. */
export function InspectorAutoLayout({
  editor,
  getCanEdit,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
}) {
  const nodes = selectedNodes(editor);
  if (!nodes.length) return null;
  if (!nodes.every((node) => node.type === "FRAME" || node.type === "COMPONENT"))
    return null;
  const mode = shared(nodes, (node) => node.layoutMode);
  const active = nodes.every((node) => node.layoutMode !== "NONE");
  const grid = nodes.every((node) => node.layoutMode === "GRID");
  const set = (changes: Partial<SceneNode>, label: string) =>
    applyToNodes(editor, getCanEdit, nodes, changes, label);
  const field = (key: keyof SceneNode, label: string) => (
    <NumberScrubField key={key} editor={editor} field={key} label={label} getCanEdit={getCanEdit} />
  );
  const flow = shared(nodes, (node) => node.layoutDirection);
  return (
    <section className="space-y-2 border-t border-border p-3">
      <SectionTitle>Auto layout</SectionTitle>
      <InspectorSelect
        label="Auto layout direction"
        className="w-full"
        value={mode ?? ""}
        mixed={mode === null}
        disabled={!getCanEdit()}
        options={MODES}
        onChange={(next: LayoutMode) => {
          if (!getCanEdit()) return;
          editor.undo.runBatch("Auto layout", () =>
            nodes.forEach((node) => editor.setLayoutMode(node.id, next)),
          );
        }}
      />
      {active && (
        <>
          <div className="grid grid-cols-2 gap-2">
            {grid
              ? [field("gridColumnGap", "Column gap"), field("gridRowGap", "Row gap")]
              : [field("itemSpacing", "Gap"), field("counterAxisSpacing", "Row gap")]}
            {PADDING.map(([key, label]) => field(key, label))}
          </div>
          {!grid && <AlignMatrix editor={editor} nodes={nodes} getCanEdit={getCanEdit} />}
          {grid && nodes.length === 1 && nodes[0] && (
            <GridTracks
              key={nodes[0].id}
              editor={editor}
              node={nodes[0]}
              getCanEdit={getCanEdit}
            />
          )}
          {!grid && (
            <>
              <label className="flex items-center gap-2 type-caption">
                <input
                  type="checkbox"
                  aria-label="Auto gap"
                  checked={nodes.every((node) => node.primaryAxisAlign === "SPACE_BETWEEN")}
                  disabled={!getCanEdit()}
                  onChange={(event) =>
                    set(
                      { primaryAxisAlign: event.target.checked ? "SPACE_BETWEEN" : "MIN" },
                      event.target.checked ? "Set gap to auto" : "Set gap to fixed",
                    )
                  }
                />
                Auto gap
              </label>
              <label className="flex items-center gap-2 type-caption">
                <input
                  type="checkbox"
                  aria-label="Wrap layout"
                  checked={nodes.every((node) => node.layoutWrap === "WRAP")}
                  disabled={!getCanEdit()}
                  onChange={(event) =>
                    set(
                      { layoutWrap: event.target.checked ? "WRAP" : "NO_WRAP" },
                      "Wrap layout",
                    )
                  }
                />
                Wrap
              </label>
            </>
          )}
          <InspectorSelect
            label="Flow direction"
            className="w-full"
            value={flow ?? ""}
            mixed={flow === null}
            disabled={!getCanEdit()}
            options={FLOW}
            onChange={(next) => set({ layoutDirection: next }, "Change layout direction")}
          />
        </>
      )}
    </section>
  );
}
