import type { CanvasChromeProps } from "../../model/chrome.js";
import { useEditorRevision } from "../../runtime/useEditorRevision.js";
import { ExportControls } from "./ExportControls.js";
import { SectionTitle } from "./SectionTitle.js";
/** Inspector Export section: the shared finite export controls for the current selection. */
export function CanvasExport(props: Pick<CanvasChromeProps, "view" | "onSettle">) {
  useEditorRevision(props.view.editor);
  return (
    <section className="space-y-2 border-t border-border p-3">
      <SectionTitle>Export</SectionTitle>
      <ExportControls {...props} />
    </section>
  );
}
