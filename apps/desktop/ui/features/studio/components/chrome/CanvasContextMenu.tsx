import { useEffect, useRef, useState } from "react";
import type { CanvasChromeProps } from "../../model/chrome.js";
import { ErrorNotice } from "../../../../components/ErrorNotice.js";
import { PopoverMenu, PopoverMenuRow, MenuDivider } from "../../../../components/menu/PopoverMenu.js";
import { showErrorToast } from "../../../../components/toast.js";
import { BringToFront, ClipboardPaste, CopyPlus, FileDown, Frame, Group, ImageDown, ImagePlus, LockOpen, Scan, Scissors, SendToBack, SquareDashedMousePointer, Trash2, Ungroup } from "lucide-react";
import { exportFig, exportPng } from "../../api/files.js";
import { drawingLink } from "@exec-studio/core/sketch";
import { ExternalLink } from "lucide-react";
import { openExternalUrl } from "../../../../platform/tauri/window.js";
import { copyCanvasPng } from "../../runtime/canvas-png-clipboard.js";
import { useExportScope } from "../../runtime/export-scope.js";
import { MAX_CODE_NODES } from "../../model/export-targets.js";
import { selectionFlagIsSet, toggleSelectionFlag } from "../../runtime/canvas-layer-commands.js";
import { CodeGlyph, CopyGlyph, EditGlyph, EyeClosedGlyph, EyeOpenGlyph, ImageFileGlyph, LockGlyph } from "../../../../components/icons/index.js";

type Props = Pick<
  CanvasChromeProps,
  "view" | "contextMenu" | "onDismissContextMenu" | "onFocusPrompt" | "onCopySelection" | "onPasteAt" | "onSettle"
> &
  Partial<Pick<CanvasChromeProps, "onImportAt" | "isCurrent">> & {
    getCanEdit: () => boolean;
    onRenameLayer?: (nodeId: string) => void;
  };

const key = (label: string) => <span className="type-hint text-muted-foreground">{label}</span>;
/** Copy, Cut and Paste use the same owners as the shortcuts; Export starts the shared native file action, as the inspector does. */
export function CanvasContextMenu(props: Props) {
  const event = props.contextMenu;
  const editor = props.view.editor;
  const [error, setError] = useState<string | null>(null);
  const active = useRef<{ event: typeof event; current: boolean }>({ event, current: true });
  const copying = useRef(false);
  active.current.event = event;
  useEffect(() => {
    active.current.current = true;
    return () => { active.current.current = false; };
  }, []);
  const scope = useExportScope();
  if (!event || !editor) return null;
  const ids = [...editor.state.selectedIds];
  const one = ids.length === 1 ? (ids[0] ?? null) : null;
  const node = one ? editor.graph.getNode(one) : undefined;
  const link = node && drawingLink(node);
  const dismiss = () => { setError(null); props.onDismissContextMenu(); };
  const focus = props.onFocusPrompt;
  /** View actions never need edit authority; document actions recheck the CURRENT session at click time. */
  const view = (run: () => void) => () => {
    run();
    dismiss();
  };
  const edit = (run: () => void) => () => {
    if (!props.getCanEdit()) {
      setError("This canvas can't be edited right now.");
      return;
    }
    try {
      run();
      dismiss();
    } catch {
      setError("That change could not be made. Try again.");
    }
  };
  const reportAfterDismiss = (work: Promise<void>, message: string, id: string) => {
    void work.catch(() => {
      showErrorToast(message, id);
    });
  };
  /** Cut deletes exactly what was copied, and only when the copy succeeded. */
  const cut = () => {
    void props.onCopySelection().then(() => {
      const now = [...editor.state.selectedIds];
      if (props.getCanEdit() && now.length === ids.length && now.every((id, index) => id === ids[index])) editor.deleteSelected();
    }).catch(() => undefined);
  };
  /** Input settles first; a refused start (another dialog is open) or a failure reaches the chrome status or toast, never this closed menu. */
  const exportSelection = (start: (projectId: string) => Promise<unknown>) => {
    const projectId = scope?.projectId;
    if (!scope || !projectId) return;
    void props.onSettle().then(() => start(projectId)).catch(() => {
      showErrorToast("Couldn't export selection. Try again.", "canvas:export");
    });
  };
  const exportPngAction = () => exportSelection((projectId) =>
    scope!.start("export_png", () => exportPng({ project_id: projectId, node_id: one!, scale: 2 })));
  const exportFigAction = () => exportSelection((projectId) =>
    scope!.start("export_fig", () => exportFig({ project_id: projectId, node_ids: ids })));
  const locked = selectionFlagIsSet(editor, "locked");
  const hidden = selectionFlagIsSet(editor, "visible");
  /** Copies derived text; a layer with nothing to export copies nothing and says so. */
  const copyText = (text: string | null) => {
    if (!text || typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      showErrorToast("Nothing was copied. Try again.", "canvas:copy-text");
      return;
    }
    void navigator.clipboard.writeText(text).catch(() => {
      showErrorToast("Couldn't copy to clipboard. Try again.", "canvas:copy-text");
    });
  };
  const copyPng = () => {
    const owner = event.nativeEvent.view;
    if (!owner || copying.current) return;
    copying.current = true;
    const current = () => active.current.current && active.current.event === event && (props.isCurrent?.() ?? true);
    void copyCanvasPng(owner, editor, ids, props.onSettle, current).then(
      () => { if (current()) dismiss(); },
      () => {
        if (current()) setError("Nothing was copied. Try a smaller selection.");
        else showErrorToast("Nothing was copied. Try a smaller selection.", "canvas:copy-png");
      },
    ).finally(() => { copying.current = false; });
  };
  const row = (label: string, icon: typeof CopyGlyph, run: () => void, shortcut?: string, enabled = true, editing = true) => (
    <PopoverMenuRow
      label={label}
      icon={icon}
      density="compact"
      trailing={shortcut ? key(shortcut) : undefined}
      disabled={!enabled || (editing && !props.view.canEdit)}
      onClick={editing ? edit(run) : view(run)}
    />
  );
  return (
    <PopoverMenu
      target={{ x: event.nativeEvent.clientX, y: event.nativeEvent.clientY }}
      width={232}
      ariaLabel={ids.length ? "Layer context" : "Canvas context"}
      trigger={() => null}
      onDismiss={dismiss}
    >
      <div data-canvas-theme-scope>
        {ids.length === 0 ? (
          <>
            {row("Paste here", ClipboardPaste, () => { void props.onPasteAt(event.documentPoint).catch(() => undefined); }, "⌘V")}
            {props.onImportAt && row("Import image here", ImagePlus, () => { void props.onImportAt!(event.documentPoint).catch(() => undefined); }, "I")}
            {row("Select all", SquareDashedMousePointer, () => editor.selectAll(), "⌘A", true, false)}
            {row("Zoom to fit", Scan, () => editor.zoomToFit(), "⇧1", true, false)}
            {focus && <MenuDivider />}
            {focus && row("Generate image here", ImageFileGlyph, () => focus({ kind: "generate_here", at: event.documentPoint }))}
          </>
        ) : (
          <>
            {link && row("Open link in browser", ExternalLink, () => reportAfterDismiss(openExternalUrl(link.href), "Couldn't open link in your browser. Try again.", "canvas:open-link"), undefined, true, false)}
            {row("Copy", CopyGlyph, () => { void props.onCopySelection().catch(() => undefined); }, "⌘C", true, false)}
            {row("Cut", Scissors, cut, "⌘X")}
            {row("Paste", ClipboardPaste, () => { void props.onPasteAt().catch(() => undefined); }, "⌘V")}
            <MenuDivider />
            {row("Duplicate", CopyPlus, () => editor.duplicateSelected(), "⌘D")}
            {row("Delete", Trash2, () => editor.deleteSelected(), "⌫")}
            <MenuDivider />
            {row("Bring forward", BringToFront, () => editor.bringForward(), "⌘]")}
            {row("Send backward", SendToBack, () => editor.sendBackward(), "⌘[")}
            <MenuDivider />
            {row("Group", Group, () => editor.groupSelected(), "⌘G")}
            {row("Frame selection", Frame, () => editor.frameSelection(), "⌥⌘G")}
            {node?.type === "GROUP" && row("Ungroup", Ungroup, () => editor.ungroupSelected(), "⇧⌘G")}
            <MenuDivider />
            {one && row("Rename", EditGlyph, () => props.onRenameLayer?.(one), undefined, Boolean(props.onRenameLayer))}
            {row(locked ? "Unlock" : "Lock", locked ? LockOpen : LockGlyph, () => toggleSelectionFlag(editor, "locked"), "⇧⌘L")}
            {row(hidden ? "Show" : "Hide", hidden ? EyeOpenGlyph : EyeClosedGlyph, () => toggleSelectionFlag(editor, "visible"), "⇧⌘H")}
            {focus && <MenuDivider />}
            {focus && one && node && row("Generate image into this", ImageFileGlyph, () => focus({ kind: "generate_into", nodeId: one }), undefined, node.type !== "TEXT")}
            {focus && one && node && row("New version", ImageFileGlyph, () => focus({ kind: "new_version", nodeId: one }), undefined, node.fills.some((fill) => fill.type === "IMAGE"))}
            {row("Copy as JSX", CodeGlyph, () => copyText(editor.copySelectionAsJSX(ids)), undefined, true, false)}
            <PopoverMenuRow label="Copy as PNG" icon={ImageDown} density="compact" disabled={ids.length > 256} onClick={copyPng} />
            {row("Copy as SVG", CodeGlyph, () => copyText(editor.copySelectionAsSVG(ids)), undefined, true, false)}
            <MenuDivider />
            {row("Export as PNG", ImageDown, exportPngAction, undefined, Boolean(scope && one), false)}
            {row("Export as Figma file", FileDown, exportFigAction, undefined, Boolean(scope) && ids.length <= MAX_CODE_NODES, false)}
          </>
        )}
        {error && <ErrorNotice title={error} onDismiss={() => setError(null)} />}
      </div>
    </PopoverMenu>
  );
}
