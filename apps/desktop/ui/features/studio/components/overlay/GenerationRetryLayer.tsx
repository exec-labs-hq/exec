import { useEffect, useReducer, useState, type RefObject } from "react";
import { RotateCw } from "lucide-react";
import type { Editor } from "@exec-studio/core/editor";
import type { GenerationOverlayOwner } from "../../runtime/generation-overlay-owner.js";
import type { GenerationRetry } from "../../runtime/useGenerationRetry.js";
import { useEditorRevision } from "../../runtime/useEditorRevision.js";
import { contains, nodeScreenRect } from "./retry-layout.js";

const REVEALED = "pointer-events-auto opacity-100";
/** Keeps the button just under the placeholder's centered "Generation failed" label. */
const RETRY_OFFSET = 18;
const HIDDEN = "pointer-events-none opacity-0 focus-visible:opacity-100";

/**
 * HTML Try again buttons for failed placeholders (design 8.4), positioned from the editor viewport.
 * The canvas overlay stays presentation-only; a button appears on hover or selection and is also
 * reachable by keyboard. A click is one explicit retry call, never automatic.
 */
export function GenerationRetryLayer({ editor, owner, pane, retry, canEdit }: {
  editor: Editor;
  owner: GenerationOverlayOwner;
  pane: RefObject<HTMLElement | null>;
  retry: GenerationRetry;
  canEdit: () => boolean;
}) {
  const [, repaint] = useReducer((value: number) => value + 1, 0);
  const [hovered, setHovered] = useState<string | null>(null);
  useEditorRevision(editor, { viewport: true, preview: true });
  useEffect(() => owner.subscribe(repaint), [owner]);
  const targets = owner.getRetryTargets();
  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    const move = (event: PointerEvent) => {
      const box = element.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      const hit = owner.getRetryTargets().find(target =>
        target.nodeIds.some(id => { const rect = nodeScreenRect(editor, id); return rect && contains(rect, x, y); }));
      setHovered(hit?.generationId ?? null);
    };
    const leave = () => setHovered(null);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerleave", leave);
    return () => { element.removeEventListener("pointermove", move); element.removeEventListener("pointerleave", leave); };
  }, [pane, editor, owner]);
  if (!canEdit()) return null;
  return <div className="pointer-events-none absolute inset-0" data-testid="generation-retry-layer">
    {targets.map(target => {
      const rect = nodeScreenRect(editor, target.nodeIds[0]!);
      if (!rect) return null;
      const selected = target.nodeIds.some(id => editor.state.selectedIds.has(id));
      const active = selected || hovered === target.generationId || retry.pending === target.generationId;
      const notice = retry.notice?.generationId === target.generationId ? retry.notice.message : null;
      return <div key={target.generationId} className="absolute flex -translate-x-1/2 flex-col items-center gap-1"
        style={{ left: rect.x + rect.width / 2, top: rect.y + rect.height / 2 + RETRY_OFFSET }}>
        <button type="button" title="Retry" aria-label="Retry generation" disabled={retry.pending !== null} onClick={() => { void retry.retry(target.generationId); }}
          className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-sm border border-border-strong bg-floating-panel px-3 type-button text-foreground shadow-floating outline-none transition-opacity duration-(--duration-fast) interactive-surface focus-visible:ring-1 focus-visible:ring-primary disabled:opacity-60 ${active ? REVEALED : HIDDEN}`}>
          <RotateCw size={12} className={retry.pending === target.generationId ? "animate-spin" : undefined} aria-hidden />
          Retry
        </button>
        {notice && <span role="status" className="w-max max-w-60 rounded-sm bg-floating-panel px-2 py-1 text-center type-caption text-muted-foreground shadow-floating">{notice}</span>}
      </div>;
    })}
  </div>;
}
