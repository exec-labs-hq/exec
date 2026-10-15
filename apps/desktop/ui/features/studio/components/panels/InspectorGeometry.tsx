import type { Editor } from "@exec-studio/core/editor";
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
  return (
    <>
      <InspectorPosition editor={editor} getCanEdit={getCanEdit} />
      <InspectorLayout editor={editor} getCanEdit={getCanEdit} />
      <InspectorAutoLayout editor={editor} getCanEdit={getCanEdit} />
    </>
  );
}
