import type { Editor } from "@exec-studio/core/editor";
import { hasBoundSketchEndpoints } from "@exec-studio/core/sketch";
import { selectedNodes } from "../../model/selection.js";
import { InspectorAutoLayout } from "./InspectorAutoLayout.js";
import { InspectorLayout } from "./InspectorLayout.js";
import { InspectorPosition } from "./InspectorPosition.js";
/** Position, Layout (Fixed/Hug/Fill) and Auto layout sections for the current selection. */
export function InspectorGeometry({
  editor,
  getCanEdit,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
}) {
  if (!selectedNodes(editor).length) return null;
  const canChangeGeometry = () => getCanEdit() && !selectedNodes(editor).some(hasBoundSketchEndpoints);
  return (
    <>
      <InspectorPosition editor={editor} getCanEdit={canChangeGeometry} />
      <InspectorLayout editor={editor} getCanEdit={canChangeGeometry} />
      <InspectorAutoLayout editor={editor} getCanEdit={getCanEdit} />
    </>
  );
}
