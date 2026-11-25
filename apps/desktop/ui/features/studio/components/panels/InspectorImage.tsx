import type { Editor } from "@exec-studio/core/editor";
import { parseDerivedFillKey, type ImageScaleMode } from "@exec-studio/scene-graph";
import { ErrorNotice } from "../../../../components/ErrorNotice.js";
import { fileOperationNotice } from "../../model/export-targets.js";
import { formatImportToast } from "../../model/import-notice.js";
import { imageProvenance, provenanceLine } from "../../model/image-provenance.js";
import type { CanvasChromeProps } from "../../model/chrome.js";
import { selectedNodes } from "../../model/selection.js";
import { useExportScope } from "../../runtime/export-scope.js";
import { useImageReplace } from "../../runtime/useImageReplace.js";
import { ChromeButton } from "../chrome/ChromeButton.js";
import { InspectorSelect } from "./InspectorSelect.js";
import { SectionTitle } from "./SectionTitle.js";
const MODES = [
  { value: "FILL", label: "Fill" },
  { value: "FIT", label: "Fit" },
  { value: "CROP", label: "Crop" },
  { value: "TILE", label: "Tile" },
] as const;
/**
 * Image fills of ONE selected layer: fit mode, provenance, New version, Replace. The UI never
 * edits or creates an image hash: fit mode preserves every other paint field, and Replace goes
 * through the native dialog and host `media.replace` (immutable media authority, contracts 2.3).
 */
export function InspectorImage({
  editor,
  view,
  getCanEdit,
  onSettle,
  onFocusPrompt,
}: {
  editor: Editor;
  getCanEdit: () => boolean;
} & Pick<CanvasChromeProps, "view" | "onSettle"> &
  Partial<Pick<CanvasChromeProps, "onFocusPrompt">>) {
  const scope = useExportScope();
  const { replace, error } = useImageReplace(view, getCanEdit, onSettle);
  const nodes = selectedNodes(editor);
  const node = nodes.length === 1 ? nodes[0] : undefined;
  const images = (node?.fills ?? []).flatMap((fill, index) =>
    fill.type === "IMAGE" && fill.imageHash && !parseDerivedFillKey(fill.imageHash)
      ? [{ fill, index, hash: fill.imageHash }]
      : [],
  );
  if (!node || node.media || !images.length) return null;
  const hasRichToast =
    scope?.action === "replace_image" && formatImportToast(scope.status, null, "replace") !== null;
  const notice = hasRichToast
    ? null
    : fileOperationNotice(
        scope?.action === "replace_image" ? "replace_image" : null,
        scope?.status ?? null,
      );
  const mode = (index: number, next: ImageScaleMode) => {
    if (!getCanEdit()) return;
    editor.undo.runBatch("Change image fit", () =>
      editor.updateNodeWithUndo(
        node.id,
        {
          fills: node.fills.map((fill, at) =>
            at === index ? { ...fill, imageScaleMode: next } : fill,
          ),
        },
        "Change image fit",
      ),
    );
  };
  return (
    <section className="space-y-2 border-t border-border p-3" aria-label="Image">
      <SectionTitle>Image</SectionTitle>
      {images.map(({ fill, index, hash }) => {
        const line = view.project
          ? provenanceLine(imageProvenance(view.project, hash))
          : null;
        return (
          <div key={index} className="space-y-1">
            <InspectorSelect
              label={`Image ${index + 1} fit mode`}
              className="w-full"
              value={fill.imageScaleMode ?? "FILL"}
              disabled={!getCanEdit()}
              options={MODES}
              onChange={(next) => mode(index, next)}
            />
            {line && <p className="type-caption text-muted-foreground">{line}</p>}
            <div className="flex gap-1">
              {onFocusPrompt && (
                <ChromeButton
                  tooltip="Remix"
                  aria-label="New version"
                  onClick={() => onFocusPrompt({ kind: "new_version", nodeId: node.id })}
                >
                  New version
                </ChromeButton>
              )}
              <ChromeButton
                tooltip="Replace"
                aria-label={`Replace image ${index + 1}`}
                disabled={!getCanEdit() || !scope || scope.status?.state === "pending"}
                onClick={() => void replace(node.id, index, hash)}
              >
                Replace…
              </ChromeButton>
            </div>
          </div>
        );
      })}
      {(error || notice?.tone === "error") && (
        <ErrorNotice title={(error ?? notice?.text)!} />
      )}
      {!error && notice && notice.tone !== "error" && (
        <p role="status" className="type-caption text-muted-foreground">
          {notice.text}
        </p>
      )}
    </section>
  );
}
