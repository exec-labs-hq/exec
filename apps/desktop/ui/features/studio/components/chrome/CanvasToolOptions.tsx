import type { Ref } from "react";
import {
  Circle, Diamond, Eraser, Film, ImagePlus, Lock, LockOpen, MessageSquare, Minus, MoveUpRight, PenTool, Pentagon, Pointer, Square, Star, Type,
} from "lucide-react";
import type { Tool } from "@exec-studio/core/editor/types";
import type { SketchStyle } from "@exec-studio/core/sketch";
import { CanvasDrawingStyleBar } from "./CanvasDrawingStyleBar.js";
import { ChromeButton } from "./ChromeButton.js";

const shapes = [
  ["RECTANGLE", "Rectangle (R)", Square],
  ["ELLIPSE", "Ellipse (O)", Circle],
  ["DIAMOND", "Diamond", Diamond],
  ["LINE", "Line (L)", Minus],
  ["POLYGON", "Polygon", Pentagon],
  ["STAR", "Star", Star],
] as const;
const drawing = [
  ["PEN", "Pen (P)", PenTool],
  ["ARROW", "Arrow (A)", MoveUpRight],
  ["ERASER", "Eraser (E)", Eraser],
  ["LASER", "Laser pointer", Pointer],
] as const;

export function CanvasToolOptions({
  id, panelRef, active, canEdit, narrow, importImage, addToTimeline, ask, canAsk, choose, locked, toggleLock, style, onStyle,
}: {
  id: string;
  panelRef: Ref<HTMLDivElement>;
  active: Tool;
  canEdit: boolean;
  narrow?: boolean;
  importImage: () => void;
  addToTimeline?: () => void;
  ask?: () => void;
  canAsk: boolean;
  choose: (tool: Tool) => void;
  locked?: boolean;
  toggleLock?: () => void;
  style?: SketchStyle;
  onStyle?: (style: SketchStyle) => void;
}) {
  const showStyle = canEdit && onStyle && (active === "DRAW" || active === "ARROW" || active === "RECTANGLE" ||
    active === "ELLIPSE" || active === "DIAMOND");
  return <div
    data-canvas-obstacle ref={panelRef} id={id} tabIndex={-1} role="group" aria-label="More Canvas tools and options"
    className="pointer-events-auto z-10 min-h-0 w-72 max-w-full overflow-y-auto overscroll-contain rounded-card border border-border bg-floating-panel p-1.5 shadow-floating outline-none"
  >
    <div className="grid grid-cols-2 gap-x-2">
      {([["Shapes", shapes], ["Drawing", drawing]] as const).map(([label, tools]) =>
        <div key={label} role="group" aria-label={label} className="min-w-0">
          <div className="flex min-h-6 items-center justify-between pl-2">
            <span className="type-micro text-muted-foreground">{label}</span>
            {label === "Drawing" && toggleLock && <ChromeButton size="compact"
              aria-label="Keep tool active"
              tooltip={locked ? "Tool stays selected after drawing. Click to turn off." : "Keep the current tool selected after drawing."}
              disabled={!canEdit} tone={locked ? "active" : "quiet"} aria-pressed={Boolean(locked)} onClick={toggleLock}>
              {locked ? <Lock size={13} aria-hidden /> : <LockOpen size={13} aria-hidden />}
            </ChromeButton>}
          </div>
          {tools.map(([tool, name, Glyph]) =>
            <ChromeButton key={tool} size="barText" className="w-full justify-start"
              aria-label={name} disabled={!canEdit} aria-pressed={active === tool} tone={active === tool ? "pressed" : "quiet"}
              onClick={() => choose(tool)}>
              <Glyph size={15} className="shrink-0" /><span className="truncate">{name}</span>
            </ChromeButton>,
          )}
        </div>,
      )}
    </div>
    {(narrow || showStyle) && <div role="separator" className="-mx-1.5 my-1 border-t border-border" />}
    {narrow && <div className="grid grid-cols-2">
      <ChromeButton size="barText" className="justify-start" aria-label="Text (T)" aria-pressed={active === "TEXT"}
        disabled={!canEdit} onClick={() => choose("TEXT")}><Type size={15} />Text</ChromeButton>
      <ChromeButton size="barText" className="justify-start" aria-label="Import image (I)"
        disabled={!canEdit} onClick={importImage}><ImagePlus size={15} />Image</ChromeButton>
      {addToTimeline && <ChromeButton size="barText" className="justify-start" aria-label="Add to timeline"
        disabled={!canEdit} onClick={addToTimeline}><Film size={15} />Timeline</ChromeButton>}
      {ask && <ChromeButton size="barText" className="justify-start" aria-label="Ask about selection"
        disabled={!canAsk} onClick={ask}><MessageSquare size={15} />Ask</ChromeButton>}
    </div>}
    {showStyle && <CanvasDrawingStyleBar active={active} style={style} onStyle={onStyle} />}
  </div>;
}
