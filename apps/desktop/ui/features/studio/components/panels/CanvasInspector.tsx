import type { CanvasChromeProps } from "../../model/chrome.js";
import { nodeTypeLabel } from "../../model/node-label.js";
import { selectedNodes } from "../../model/selection.js";
import { ExportScopeBoundary } from "../../runtime/export-scope.js";
import { useEditorRevision } from "../../runtime/useEditorRevision.js";
import { useStudioWorkspace } from "../../runtime/workspace-context.js";
import { InspectorConnections } from "./InspectorConnections.js";
import { InspectorGeometry } from "./InspectorGeometry.js";
import { InspectorText } from "./InspectorText.js";
import { InspectorPaints } from "./InspectorPaints.js";
import { InspectorEffects } from "./InspectorEffects.js";
import { InspectorStrokeOptions } from "./InspectorStrokeOptions.js";
import { InspectorImage } from "./InspectorImage.js";
import { InspectorMedia } from "./InspectorMedia.js";
import { CanvasExport } from "./CanvasExport.js";
type InspectorProps = Pick<CanvasChromeProps, "view" | "tab" | "onSettle"> &
  Partial<Pick<CanvasChromeProps, "onFocusPrompt" | "onAddImageFill">>;
/**
 * The design inspector. The card clips its own rounded corners and only the body scrolls, so a long
 * selection never scrolls the border or the corners away. Export is the pinned footer: always in reach.
 */
export function CanvasInspector(props: InspectorProps) {
  const owner = useStudioWorkspace();
  const editor = props.view.editor;
  useEditorRevision(editor);
  if (!editor) return null;
  const selected = selectedNodes(editor);
  const target = selected[0];
  // The live session's edit authority, read synchronously by every control. `lookup` is the
  // render-safe read (never creates a session); no live session answers false, so editing fails closed.
  const getCanEdit = () => owner.lookup(props.tab)?.getCanEdit() ?? false;
  const projectId = String(props.view.project?.meta.get("id") ?? "");
  return (
    <ExportScopeBoundary projectId={projectId}>
      <section
        aria-label="Canvas inspector"
        className="flex min-h-0 flex-col overflow-hidden rounded-card border border-border bg-canvas-panel text-foreground shadow-canvas-panel"
      >
        {selected.length ? (
          <>
            <header className="shrink-0 border-b border-border px-3 py-2">
              <p className="type-caption text-muted-foreground">
                {selected.length > 1 ? `${selected.length} layers` : nodeTypeLabel(target?.type ?? "")}
              </p>
              <p className="truncate type-button">
                {selected.length > 1 ? "Selection" : target?.name}
              </p>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {selected.length === 1 && target && <InspectorConnections editor={editor} id={target.id} getCanEdit={getCanEdit} />}
              <InspectorGeometry editor={editor} getCanEdit={getCanEdit} />
              <InspectorPaints editor={editor} getCanEdit={getCanEdit} field="fills" onAddImageFill={props.onAddImageFill} />
              <InspectorPaints editor={editor} getCanEdit={getCanEdit} field="strokes" />
              <InspectorStrokeOptions editor={editor} getCanEdit={getCanEdit} />
              <InspectorEffects editor={editor} getCanEdit={getCanEdit} />
              <InspectorText editor={editor} getCanEdit={getCanEdit} />
              <InspectorImage
                editor={editor}
                getCanEdit={getCanEdit}
                view={props.view}
                onSettle={props.onSettle}
                onFocusPrompt={props.onFocusPrompt}
              />
              <InspectorMedia
                editor={editor}
                view={props.view}
                onFocusPrompt={props.onFocusPrompt}
              />
            </div>
            <div className="shrink-0">
              <CanvasExport view={props.view} onSettle={props.onSettle} />
            </div>
          </>
        ) : (
          <p className="p-3 type-caption text-muted-foreground">Select a layer to edit its design.</p>
        )}
      </section>
    </ExportScopeBoundary>
  );
}
