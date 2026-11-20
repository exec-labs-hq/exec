import { ChevronRight, Eye, EyeOff, Lock, Unlock } from "lucide-react";
import type { DragEvent, MouseEvent, ReactNode } from "react";
import type { LayerNode } from "@exec-studio/input/layers/types";
import type { LayerDropKind } from "../../model/layer-drop.js";
import { ChromeButton } from "../chrome/ChromeButton.js";

export interface LayerRowProps {
  node: LayerNode;
  level: number;
  hasChildren: boolean;
  top: number;
  selected: boolean;
  expanded: boolean;
  indicator: LayerDropKind | null;
  draggable: boolean;
  editing: ReactNode | null; // the rename input while this row is renamed
  onToggleExpand: () => void;
  onSelect: (event: MouseEvent) => void;
  onRename: () => void;
  onToggleVisible: () => void;
  onToggleLock: () => void;
  onDragStart: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
}

/** One 28 px virtualized row; hover or a non-default state reveals the visibility and lock buttons. */
export function LayerRow(p: LayerRowProps) {
  const { node } = p;
  return (
    <div
      role="treeitem"
      aria-level={p.level}
      aria-selected={p.selected}
      aria-expanded={p.hasChildren ? p.expanded : undefined}
      draggable={p.draggable && !p.editing}
      onDragStart={p.onDragStart}
      onDragEnd={p.onDragEnd}
      onDragOver={p.onDragOver}
      onDrop={p.onDrop}
      onClick={(event) => {
        if (!(event.target as Element).closest("button,input")) p.onSelect(event);
      }}
      onDoubleClick={p.onRename}
      className={`group absolute left-0 right-0 flex h-7 items-center gap-1 rounded-sm px-1 type-caption ${p.selected ? "bg-canvas-selection-wash text-foreground" : "text-muted-foreground interactive-surface"} ${p.indicator === "child" ? "ring-2 ring-canvas-selection" : ""} ${p.indicator === "above" ? "border-t-2 border-canvas-selection" : ""} ${p.indicator === "below" ? "border-b-2 border-canvas-selection" : ""}`}
      style={{ top: p.top, paddingLeft: p.level * 14 }}
    >
      {p.hasChildren ? (
        <button
          type="button"
          aria-label={`Expand ${node.name}`}
          title={p.expanded ? "Collapse" : "Expand"}
          className="interactive-surface rounded-sm"
          onClick={p.onToggleExpand}
        >
          <ChevronRight size={12} className={p.expanded ? "rotate-90" : ""} />
        </button>
      ) : (
        <span className="w-3" />
      )}
      {p.editing ?? <span className="min-w-0 flex-1 truncate">{node.name}</span>}
      <span className={`flex ${node.visible && !node.locked ? "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" : ""}`}>
        <ChromeButton
          size="compact"
          tooltip={node.visible ? "Hide" : "Show"}
          aria-label={`${node.visible ? "Hide" : "Show"} ${node.name}`}
          onClick={p.onToggleVisible}
        >
          {node.visible ? <Eye size={12} /> : <EyeOff size={12} />}
        </ChromeButton>
        <ChromeButton
          size="compact"
          tooltip={node.locked ? "Unlock" : "Lock"}
          aria-label={`${node.locked ? "Unlock" : "Lock"} ${node.name}`}
          onClick={p.onToggleLock}
        >
          {node.locked ? <Lock size={12} /> : <Unlock size={12} />}
        </ChromeButton>
      </span>
    </div>
  );
}
