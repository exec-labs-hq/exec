import { Plus } from "lucide-react";
import type { Editor } from "@exec-studio/core/editor";
import { DEFAULT_SHAPE_FILL } from "@exec-studio/core/constants";
import type { SceneNode } from "@exec-studio/scene-graph";
import { newStrokeGeometry } from "@exec-studio/scene-graph/node-defaults";
import { selectedNodes } from "../../model/selection.js";
import { useColorBinding, type PaintField } from "../../runtime/useColorBinding.js";
import { useItemPreview } from "../../runtime/useItemPreview.js";
import { ChromeButton } from "../chrome/ChromeButton.js";
import { PaintRow, type Paint, type PaintContext } from "./PaintRow.js";
import { SectionTitle } from "./SectionTitle.js";
export function InspectorPaints({
  editor,
  getCanEdit,
  field,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
  field: PaintField;
}) {
  const nodes = selectedNodes(editor);
  if (!nodes.length) return null;
  // Keyed by target so a selection change remounts, closing pickers and cancelling previews.
  return (
    <PaintsBody
      key={`${field}:${nodes.map((node) => node.id).join("\0")}`}
      editor={editor}
      getCanEdit={getCanEdit}
      field={field}
      nodes={nodes}
    />
  );
}
function PaintsBody({
  editor,
  getCanEdit,
  field,
  nodes,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
  field: PaintField;
  nodes: readonly SceneNode[];
}) {
  const title = field === "fills" ? "Fill" : "Stroke";
  const lower = title.toLowerCase();
  const color = useItemPreview(editor, field, `Set ${lower} color`, getCanEdit);
  const opacity = useItemPreview(editor, field, `Set ${lower} opacity`, getCanEdit);
  const weight = useItemPreview(editor, field, "Set stroke weight", getCanEdit);
  const binding = useColorBinding(editor, field, getCanEdit);
  const change: PaintContext["change"] = (transform, label) => {
    if (!getCanEdit()) return;
    editor.undo.runBatch(label, () =>
      nodes.forEach((node) =>
        editor.updateNodeWithUndo(
          node.id,
          { [field]: transform(structuredClone(node[field]) as Paint[], node) } as Partial<SceneNode>,
          label,
        ),
      ),
    );
  };
  const remove = (index: number) => {
    if (!getCanEdit()) return;
    editor.undo.runBatch(`Remove ${lower}`, () => {
      const rebind = binding.beforeRemove(nodes, index);
      nodes.forEach((node) =>
        editor.updateNodeWithUndo(
          node.id,
          { [field]: node[field].filter((_, at) => at !== index) } as Partial<SceneNode>,
          `Remove ${lower}`,
        ),
      );
      rebind();
    });
  };
  const add = () =>
    change(
      (list, node) => [
        ...list,
        {
          ...structuredClone(DEFAULT_SHAPE_FILL),
          ...(field === "strokes" ? newStrokeGeometry(node) : {}),
        },
      ],
      `Add ${lower}`,
    );
  const [lead] = nodes;
  if (!lead) return null;
  const ctx: PaintContext = {
    editor, getCanEdit, field, title, nodes, color, opacity, weight, binding, change, remove,
  };
  return (
    <section className="space-y-1 border-t border-border p-3">
      <header className="flex items-center justify-between">
        <SectionTitle>{title}</SectionTitle>
        <ChromeButton size="compact" tooltip="Add" aria-label={`Add ${lower}`} disabled={!getCanEdit()} onClick={add}>
          <Plus size={14} />
        </ChromeButton>
      </header>
      {lead[field].map((paint, index) => (
        <PaintRow key={index} ctx={ctx} paint={paint} index={index} />
      ))}
    </section>
  );
}
