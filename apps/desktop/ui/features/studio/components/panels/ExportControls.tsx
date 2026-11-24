import { useRef, useState } from "react";
import { ErrorNotice } from "../../../../components/ErrorNotice.js";
import { exportCode, exportFig, exportPng } from "../../api/files.js";
import type { CanvasChromeProps } from "../../model/chrome.js";
import {
  EXPORT_KINDS,
  FILE_ACTION,
  PNG_SCALES,
  exportHint,
  fileOperationNotice,
  type ExportKind,
  type Notice,
  type PngScale,
} from "../../model/export-targets.js";
import { useExportScope } from "../../runtime/export-scope.js";
import { ChromeButton } from "../chrome/ChromeButton.js";
import { Segmented } from "./Segmented.js";
export const EXPORT_FAILED = "This selection could not be exported. Try again.";
export const CODE_COPIED = "Copied.";
const LABELS: Record<ExportKind, string> = {
  png: "Export PNG",
  fig: "Export Figma file",
  jsx: "Copy JSX",
  tailwind: "Copy Tailwind",
};
/**
 * Finite host file operations for the selection: PNG (single layer, 1x-3x) and Figma `.fig`
 * (1..1,000 layers) through the native save dialog, JSX or Tailwind copied to the clipboard
 * (1..1,000 layers). Input is settled first. The dialog owner is the shared scope, so every control
 * reports the same pending/terminal status and a second dialog can never start. The component
 * renders what happened, nothing more.
 */
export function ExportControls({
  view,
  onSettle,
}: Pick<CanvasChromeProps, "view" | "onSettle">) {
  const scope = useExportScope();
  const [kind, setKind] = useState<ExportKind>("png");
  const [scale, setScale] = useState<PngScale>(2);
  const [local, setLocal] = useState<Notice | null>(null);
  const run = useRef(0);
  const ids = [...(view.editor?.state.selectedIds ?? [])];
  const hint = exportHint(kind, ids.length);
  const fileAction = FILE_ACTION[kind] ?? null;
  const pending = scope?.status?.state === "pending";
  const progress = fileOperationNotice(
    fileAction && scope?.action === fileAction ? fileAction : null,
    scope?.status ?? null,
  );
  // A failed file action is reported once, by the canvas chrome, whichever surface started it.
  const shared = progress?.tone === "error" ? null : progress;
  const notice = fileAction ? (local ?? shared) : local;
  const go = async () => {
    const token = ++run.current;
    setLocal(null);
    const projectId = scope?.projectId;
    if (!scope || !projectId || hint) return;
    try {
      await onSettle();
      if (token !== run.current) return;
      if (kind === "png") {
        const [nodeId] = ids;
        if (!nodeId) return;
        await scope.start("export_png", () =>
          exportPng({ project_id: projectId, node_id: nodeId, scale }),
        );
      } else if (kind === "fig") {
        await scope.start("export_fig", () =>
          exportFig({ project_id: projectId, node_ids: ids }),
        );
      } else {
        const result = await exportCode({ project_id: projectId, node_ids: ids, format: kind });
        await navigator.clipboard.writeText(result.code);
        if (token === run.current) setLocal({ tone: "info", text: CODE_COPIED });
      }
    } catch {
      if (token === run.current) setLocal({ tone: "error", text: EXPORT_FAILED });
    }
  };
  return (
    <div className="space-y-2">
      <Segmented
        label="Export format"
        value={kind}
        options={EXPORT_KINDS}
        onChange={(next) => {
          run.current += 1;
          setLocal(null);
          setKind(next);
        }}
      />
      {kind === "png" && (
        <Segmented
          label="PNG scale"
          value={scale}
          options={PNG_SCALES.map((value) => ({ value, label: `${value}x` }))}
          onChange={setScale}
        />
      )}
      <ChromeButton
        tone="primary"
        className="w-full"
        tooltip={fileAction ? "Export" : "Copy"}
        aria-label={LABELS[kind]}
        disabled={!scope || !!hint || (!!fileAction && pending)}
        onClick={() => void go()}
      >
        {fileAction ? "Export" : "Copy code"}
      </ChromeButton>
      {hint && <p className="type-caption text-muted-foreground">{hint}</p>}
      {notice && (
        notice.tone === "error" ? (
          <ErrorNotice title={notice.text} onDismiss={() => setLocal(null)} />
        ) : (
          <p role="status" className="type-caption text-muted-foreground">
            {notice.text}
          </p>
        )
      )}
    </div>
  );
}
