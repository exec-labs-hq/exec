import { useRef, useState } from "react";
import type { Editor } from "@exec-studio/core/editor";
import type { ProjectDoc } from "@exec-studio/sync";
import {
  buildLayerTreeModel,
  visibleLayerRows,
  layerSelectionForTarget,
} from "@exec-studio/input/layers/model";
import { layerDropKind, type LayerDropKind } from "../../model/layer-drop.js";
import {
  applyLayerDrop,
  type LayerDropInstruction,
  type ValueHandle,
} from "../../model/upstream/layer-drag-dispatch.js";
import { useEditorRevision } from "../../runtime/useEditorRevision.js";
import { useRenameDraft } from "../../runtime/useRenameDraft.js";
import { extractEditorNodeAsset } from "../../timeline/model/asset-items.js";
import { TIMELINE_ASSET_MIME } from "../../timeline/model/layout.js";
import { LayerRow } from "./LayerRow.js";

const ROW = 28;
const FAILED = "Layers could not be changed. Try again.";

export function LayersPanel({ editor, project, getCanEdit }: { editor: Editor; project?: ProjectDoc | null; getCanEdit: () => boolean }) {
  useEditorRevision(editor);
  const [expanded, setExpanded] = useState(new Set<string>());
  const [scroll, setScroll] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [indicator, setIndicator] = useState<{ id: string; kind: LayerDropKind } | null>(null);
  const anchor = useRef<string | null>(null);
  const dragged = useRef<string | null>(null);
  // Structural handles for the copied dispatch (its three `.value = null` resets); React state mirrors them.
  const handles = useRef({
    draggingId: { value: null } as ValueHandle<string | null>,
    instruction: { value: null } as ValueHandle<LayerDropInstruction | null>,
    instructionTargetId: { value: null } as ValueHandle<string | null>,
  });
  // Every mutating handler re-reads authority at call time and reports a thrown copied guard.
  const guarded = (work: () => void) => {
    if (!getCanEdit()) return;
    try {
      setError(null);
      work();
    } catch {
      setError(FAILED);
    }
  };
  const rename = useRenameDraft((id, value) =>
    guarded(() => {
      const name = value.trim();
      if (name && editor.graph.getNode(id)?.name !== name)
        editor.updateNodeWithUndo(id, { name }, "Rename layer");
    }),
  );
  const model = buildLayerTreeModel(editor.graph, editor.state.currentPageId);
  const rows = visibleLayerRows(model.items, expanded);
  const first = Math.max(0, Math.floor(scroll / ROW) - 4);
  const rulesFor = (id: string) => {
    const parentId = editor.graph.getNode(id)?.parentId ?? editor.state.currentPageId;
    return {
      acceptsChildren: editor.graph.isContainer(id) && editor.acceptsChildren(id),
      acceptsSiblings: editor.acceptsChildren(parentId),
    };
  };
  const zone = (event: React.DragEvent<HTMLElement>, id: string) => {
    const source = dragged.current;
    if (!source || source === id || editor.graph.isDescendant(id, source)) return null;
    const box = event.currentTarget.getBoundingClientRect();
    return layerDropKind(event.clientY - box.top, box.height, rulesFor(id));
  };
  const instructionFor = (kind: LayerDropKind): LayerDropInstruction => ({
    type: kind === "above" ? "reorder-above" : kind === "below" ? "reorder-below" : "make-child",
  });
  const apply = (sourceId: string, targetId: string, kind: LayerDropKind) =>
    guarded(() => {
      if (editor.graph.getNode(sourceId)?.locked) return;
      const h = handles.current;
      applyLayerDrop(editor, sourceId, targetId, instructionFor(kind), h.draggingId, h.instruction, h.instructionTargetId,
        (id) => setExpanded((current) => new Set(current).add(id)));
    });
  // Upstream row rule (useLayerDrag.ts canDrag): a row drags only when its OWN parent accepts children.
  const canDragRow = (id: string) =>
    getCanEdit() && editor.acceptsChildren(editor.graph.getNode(id)?.parentId ?? editor.state.currentPageId);
  return (
    <section aria-label="Layers" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <h2 className="px-3 py-2 type-button text-foreground">Layers</h2>
      {error && <p role="alert" className="px-3 type-caption text-destructive">{error}</p>}
      {rows.length === 0 && (
        <p role="status" className="px-3 pb-3 type-caption text-muted-foreground">Nothing exists</p>
      )}
      <div
        className="min-h-0 flex-1 overflow-auto px-1"
        role="tree"
        aria-label="Canvas layers"
        onScroll={(event) => setScroll(event.currentTarget.scrollTop)}
      >
        <div style={{ height: rows.length * ROW, position: "relative" }}>
          {rows.slice(first, first + 28).map(({ node, level, hasChildren }, index) => (
            <LayerRow
              key={node.id}
              node={node}
              level={level}
              hasChildren={hasChildren}
              top={(first + index) * ROW}
              selected={editor.state.selectedIds.has(node.id)}
              expanded={expanded.has(node.id)}
              indicator={indicator?.id === node.id ? indicator.kind : null}
              draggable={canDragRow(node.id)}
              editing={
                rename.target === node.id ? (
                  <input aria-label="Layer name" {...rename.inputProps()} className="min-w-0 flex-1 rounded-sm bg-muted px-1 text-foreground outline-none" />
                ) : null
              }
              onToggleExpand={() =>
                setExpanded((current) => {
                  const next = new Set(current);
                  if (!next.delete(node.id)) next.add(node.id);
                  return next;
                })
              }
              onSelect={(event) => {
                editor.select([
                  ...layerSelectionForTarget(rows.map((row) => row.node.id), editor.state.selectedIds, anchor.current, node.id, {
                    range: event.shiftKey,
                    additive: event.metaKey || event.ctrlKey,
                  }),
                ]);
                if (!event.shiftKey) anchor.current = node.id;
              }}
              onRename={() => getCanEdit() && rename.begin(node.id, node.name)}
              onToggleVisible={() => guarded(() => editor.updateNodeWithUndo(node.id, { visible: !node.visible }, "Toggle visibility"))}
              onToggleLock={() => guarded(() => editor.updateNodeWithUndo(node.id, { locked: !node.locked }, "Toggle lock"))}
              onDragStart={(event) => {
                dragged.current = node.id;
                const item = extractEditorNodeAsset(editor, project ?? null, node.id);
                if (item && event.dataTransfer) {
                  event.dataTransfer.setData(TIMELINE_ASSET_MIME, JSON.stringify({ items: [item] }));
                }
              }}
              onDragEnd={() => {
                dragged.current = null;
                setIndicator(null);
              }}
              onDragOver={(event) => {
                const kind = zone(event, node.id);
                if (kind && getCanEdit()) {
                  event.preventDefault();
                  setIndicator({ id: node.id, kind });
                } else setIndicator(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const source = dragged.current;
                const kind = zone(event, node.id);
                dragged.current = null;
                setIndicator(null);
                if (source && kind) apply(source, node.id, kind);
              }}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
