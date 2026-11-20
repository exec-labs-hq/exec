import {
  MousePointer2,
  Hand,
  Frame,
  Square,
  Circle,
  PenTool,
  Type,
  ImagePlus,
  Film,
  MessageSquare,
  ChevronDown,
  Minus,
  Star,
  Pentagon,
} from "lucide-react";
import { useState } from "react";
import type { Tool } from "@exec-studio/core/editor/types";
import type { CanvasChromeProps } from "../../model/chrome.js";
import { IMPORT_FAILED } from "../../model/import-notice.js";
import { useEditorRevision } from "../../runtime/useEditorRevision.js";
import { selectionHasTimelineMedia } from "../../timeline/model/asset-items.js";
import { ChromeButton } from "./ChromeButton.js";
const tools = [
  ["SELECT", "Select (V)", MousePointer2, "Select"],
  ["HAND", "Hand (H)", Hand, "Hand"],
  ["FRAME", "Frame (F)", Frame, "Frame"],
  ["RECTANGLE", "Rectangle (R)", Square, "Rectangle"],
  ["ELLIPSE", "Ellipse (O)", Circle, "Ellipse"],
  ["PEN", "Pen (P)", PenTool, "Pen"],
  ["TEXT", "Text (T)", Type, "Text"],
] as const;
const shapes = [
  ["LINE", "Line (L)", Minus, "Line"],
  ["POLYGON", "Polygon", Pentagon, "Polygon"],
  ["STAR", "Star", Star, "Star"],
] as const;
export function CanvasToolbar(
  props: Pick<CanvasChromeProps, "view" | "onImport" | "importError" | "onDismissImportToast" | "onFocusPrompt" | "onAddSelectionToTimeline"> & {
    getCanEdit: () => boolean;
  },
) {
  const { editor } = props.view;
  const canEdit = props.getCanEdit(); // presentation only; every handler rechecks at call time
  useEditorRevision(editor);
  const [flyout, setFlyout] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!editor) return null;
  const select = (tool: Tool) => {
    if (tool !== "SELECT" && tool !== "HAND" && !props.getCanEdit()) {
      setError("This canvas can't be edited right now.");
      return;
    }
    setError(null);
    editor.setTool(tool);
    setFlyout(false);
  };
  return (
    <div
      className="flex h-10 items-center gap-0.5 rounded-card border border-border bg-canvas-panel p-1 shadow-canvas-panel"
      role="toolbar"
      aria-label="Canvas tools"
    >
      {tools.map(([tool, label, Glyph, tip]) => (
        <ChromeButton
          key={tool}
          size="icon"
          tooltip={tip}
          aria-label={label}
          aria-pressed={editor.state.activeTool === tool}
          disabled={!canEdit && tool !== "SELECT" && tool !== "HAND"}
          tone={editor.state.activeTool === tool ? "active" : "quiet"}
          onClick={() => select(tool)}
        >
          <Glyph size={18} />
        </ChromeButton>
      ))}
      <div className="relative">
        <ChromeButton
          size="icon"
          tooltip="Shapes"
          aria-label="More shapes"
          aria-expanded={flyout}
          disabled={!canEdit}
          onClick={() => setFlyout(!flyout)}
        >
          <ChevronDown size={14} />
        </ChromeButton>
        {flyout && (
          <div
            className="absolute bottom-full left-0 mb-2 w-40 rounded-card border border-border bg-floating-panel p-1 shadow-floating"
            role="group"
            aria-label="Shape tools"
          >
            {shapes.map(([tool, label, Glyph, tip]) => (
              <ChromeButton
                key={tool}
                tooltip={tip}
                className="w-full justify-start"
                aria-label={label}
                onClick={() => select(tool)}
              >
                <Glyph size={16} />
                {label}
              </ChromeButton>
            ))}
          </div>
        )}
      </div>
      <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
      <ChromeButton
        size="icon"
        tooltip="Import"
        aria-label="Import image (I)"
        disabled={!canEdit}
        onClick={() => {
          if (!props.getCanEdit()) {
            setError("This canvas can't be edited right now.");
            return;
          }
          setError(null);
          void props
            .onImport()
            .catch(() => {
              if (!props.onDismissImportToast) setError(IMPORT_FAILED);
            });
        }}
      >
        <ImagePlus size={18} />
      </ChromeButton>
      {props.onAddSelectionToTimeline && selectionHasTimelineMedia(editor, props.view.project ?? null) && (
        <ChromeButton
          size="icon"
          tooltip="Add to timeline (Shift+Enter)"
          aria-label="Add to timeline"
          disabled={!canEdit}
          onClick={() => {
            if (!props.getCanEdit()) {
              setError("This canvas can't be edited right now.");
              return;
            }
            setError(null);
            props.onAddSelectionToTimeline?.();
          }}
        >
          <Film size={18} />
        </ChromeButton>
      )}
      {props.onFocusPrompt && (
        <ChromeButton
          size="icon"
          tooltip="Ask"
          aria-label="Ask about selection"
          disabled={editor.state.selectedIds.size === 0}
          onClick={() => props.onFocusPrompt?.({ kind: "selection" })}
        >
          <MessageSquare size={18} />
        </ChromeButton>
      )}
      {(error ?? props.importError) && (
        <span
          role="alert"
          className="absolute bottom-full mb-2 rounded-card bg-canvas-panel p-2 type-caption text-destructive"
        >
          {error ?? props.importError}
        </span>
      )}
    </div>
  );
}
