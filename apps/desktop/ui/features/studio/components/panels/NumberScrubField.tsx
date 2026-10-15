import type { Editor } from "@exec-studio/core/editor";
import type { SceneNode } from "@exec-studio/scene-graph";
import { useNodeField } from "../../runtime/useNodeField.js";
import { ScrubInput } from "./ScrubInput.js";
/** Numeric node field: same ports and DOM as before, markup now shared through ScrubInput. */
export function NumberScrubField({
  editor,
  field,
  label,
  getCanEdit,
}: {
  editor: Editor;
  field: keyof SceneNode;
  label: string;
  getCanEdit: () => boolean;
}) {
  const model = useNodeField(editor, field, `Set ${label}`, getCanEdit);
  return <ScrubInput label={label} model={model} getCanEdit={getCanEdit} />;
}
