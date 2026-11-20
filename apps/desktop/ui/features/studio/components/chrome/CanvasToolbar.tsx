import { ChevronDown, Film, Frame, Hand, ImagePlus, MessageSquare, MousePointer2, Pencil, Type } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { Tool } from "@exec-studio/core/editor/types";
import type { CanvasChromeProps } from "../../model/chrome.js";
import { IMPORT_FAILED } from "../../model/import-notice.js";
import { useEditorRevision } from "../../runtime/useEditorRevision.js";
import { selectionHasTimelineMedia } from "../../timeline/model/asset-items.js";
import { CanvasToolOptions } from "./CanvasToolOptions.js";
import { ChromeButton } from "./ChromeButton.js";

const tools = [
  ["SELECT", "Select (V)", MousePointer2],
  ["HAND", "Hand (H)", Hand],
  ["FRAME", "Frame (F)", Frame],
  ["DRAW", "Freehand (D)", Pencil],
  ["TEXT", "Text (T)", Type],
] as const;

export function CanvasToolbar(
  props: Pick<
    CanvasChromeProps,
    | "view"
    | "onImport"
    | "importError"
    | "onDismissImportToast"
    | "onFocusPrompt"
    | "onAddSelectionToTimeline"
    | "getDrawingStyle"
    | "toolLocked"
    | "onDrawingStyleChange"
    | "onToggleToolLock"
  > & {
    getCanEdit: () => boolean;
    narrow?: boolean;
    onOptionsVisibilityChange?: (open: boolean) => void;
  },
) {
  const { editor } = props.view;
  const canEdit = props.getCanEdit();
  useEditorRevision(editor);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelId = useId();
  const region = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const canOpen = canEdit || Boolean(props.narrow && props.onFocusPrompt);
  const expanded = open && canOpen && editor !== null;
  const { onOptionsVisibilityChange } = props;
  useEffect(() => { onOptionsVisibilityChange?.(expanded); }, [expanded, onOptionsVisibilityChange]);
  useEffect(() => { if (!canOpen) setOpen(false); }, [canOpen]);
  useEffect(() => {
    const owner = region.current;
    if (!expanded || !owner) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!owner.contains(event.target as Node | null)) setOpen(false);
    };
    owner.ownerDocument.addEventListener("pointerdown", dismissOutside, { capture: true });
    return () => owner.ownerDocument.removeEventListener("pointerdown", dismissOutside, { capture: true });
  }, [expanded]);

  if (!editor) return null;
  const active = editor.state.activeTool;
  const select = (tool: Tool) => {
    if (tool !== "SELECT" && tool !== "HAND" && !props.getCanEdit()) {
      setError("This canvas can't be edited right now.");
      return;
    }
    setError(null);
    editor.setTool(tool);
    setOpen(false);
  };
  const importImage = () => {
    if (!props.getCanEdit()) {
      setError("This canvas can't be edited right now.");
      return;
    }
    setOpen(false);
    setError(null);
    void props.onImport().catch(() => {
      if (!props.onDismissImportToast) setError(IMPORT_FAILED);
    });
  };
  const addToTimeline = props.onAddSelectionToTimeline && selectionHasTimelineMedia(editor, props.view.project ?? null)
    ? () => {
      if (!props.getCanEdit()) {
        setError("This canvas can't be edited right now.");
        return;
      }
      setOpen(false);
      setError(null);
      props.onAddSelectionToTimeline?.();
    }
    : undefined;
  const ask = props.onFocusPrompt && (() => {
    setOpen(false);
    props.onFocusPrompt?.({ kind: "selection" });
  });
  const canAsk = editor.state.selectedIds.size > 0;
  return (
    <div ref={region} className="pointer-events-none flex h-full min-h-0 w-full flex-col items-center justify-end gap-2"
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }} onKeyDown={event => {
        if (!expanded || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}>
      <div data-canvas-obstacle
        className="pointer-events-auto order-last flex h-10 max-w-full shrink-0 items-center gap-0.5 rounded-card border border-border bg-canvas-panel p-1 shadow-canvas-panel"
        role="toolbar" aria-label="Canvas tools">
        {tools.filter(([tool]) => !props.narrow || tool !== "TEXT").map(([tool, label, Glyph]) => (
          <ChromeButton key={tool} size="icon" className="min-w-0" tooltip={label} aria-label={label}
            aria-pressed={active === tool} disabled={!canEdit && tool !== "SELECT" && tool !== "HAND"}
            tone={active === tool ? "active" : "quiet"} onClick={() => select(tool)}>
            <Glyph size={18} />
          </ChromeButton>
        ))}
        {!props.narrow && <>
          <ChromeButton size="icon" tooltip="Import image (I)" aria-label="Import image (I)" disabled={!canEdit}
            onClick={importImage}><ImagePlus size={18} /></ChromeButton>
          {addToTimeline && <ChromeButton size="icon" tooltip="Add to timeline (Shift+Enter)" aria-label="Add to timeline"
            disabled={!canEdit} onClick={addToTimeline}><Film size={18} /></ChromeButton>}
          {ask && <ChromeButton size="icon" tooltip="Ask" aria-label="Ask about selection"
            disabled={!canAsk} onClick={ask}><MessageSquare size={18} /></ChromeButton>}
        </>}
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
        <ChromeButton ref={trigger} size="barText" className="shrink-0" tooltip="More Canvas tools"
          aria-label="More Canvas tools" aria-controls={expanded ? panelId : undefined} aria-expanded={expanded}
          tone={expanded || !tools.some(([tool]) => tool === active) ? "pressed" : "quiet"} disabled={!canOpen}
          onClick={() => { setOpen(!expanded); trigger.current?.focus(); }}
          onKeyDown={event => {
            if (!expanded || event.key !== "ArrowDown") return;
            event.preventDefault();
            panel.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
          }}>
          Tools <ChevronDown size={13} className={expanded ? "rotate-180" : undefined} />
        </ChromeButton>
      </div>
      {expanded && <CanvasToolOptions id={panelId} panelRef={panel} active={active} canEdit={canEdit} narrow={props.narrow}
        importImage={importImage} addToTimeline={addToTimeline} ask={ask} canAsk={canAsk}
        choose={tool => { select(tool); trigger.current?.focus(); }}
        locked={props.toolLocked} toggleLock={props.onToggleToolLock}
        style={props.getDrawingStyle?.(active)} onStyle={props.onDrawingStyleChange} />}
      {(error ?? props.importError) && (
        <span role="alert" className="shrink-0 rounded-card bg-canvas-panel p-2 type-caption text-destructive">
          {error ?? props.importError}
        </span>
      )}
    </div>
  );
}
