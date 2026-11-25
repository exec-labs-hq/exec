import { useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { EmptyStateCard } from "../../../../components/EmptyStateCard.js";
import { ErrorNotice } from "../../../../components/ErrorNotice.js";
import { LoadingIndicator } from "../../../../components/LoadingIndicator.js";
import { CanvasGlyph } from "../../../../components/icons/index.js";
import type { CanvasChromeProps } from "../../model/chrome.js";
import type { CanvasOpenPickerProps } from "../../model/open-picker.js";
import { useLiveSession } from "../../runtime/useLiveSession.js";
import { CanvasOpenPicker } from "./CanvasOpenPicker.js";
import { CanvasEmptyState } from "./CanvasEmptyState.js";
export function CanvasPaneStatus(
  props: Pick<CanvasChromeProps, "view" | "tab" | "onOpenCanvas" | "onCompose">,
) {
  const { view, tab } = props;
  const live = useLiveSession(tab);
  const latest = useRef({ tab, view, live });
  latest.current = { tab, view, live };
  const [picker, setPicker] = useState<CanvasOpenPickerProps | null>(null);
  const openPicker = () => {
    const session = live();
    const openCanvas = props.onOpenCanvas;
    if (!session?.isCurrent() || !openCanvas) return;
    setPicker({ tab, openCanvas, onDismiss: () => setPicker(null), isCurrent: () => {
      const current = latest.current;
      return current.live() === session && session.isCurrent() && current.view.editor === view.editor
        && current.tab.id === tab.id && current.tab.threadId === tab.threadId
        && current.tab.projectId === tab.projectId;
    } });
  };
  if (view.state === "loading")
    return (
      <div className="absolute inset-0 grid place-items-center">
        <LoadingIndicator label="Loading canvas" visuallyHidden />
      </div>
    );
  if (view.state === "failed" || view.state === "missing")
    return (
      <>
        {view.state === "failed" && (
          <ErrorNotice
            title="This canvas couldn't open."
            description="Try opening it again."
            action={{ label: "Try again", onClick: () => view.retry() }}
          />
        )}
        <div className="absolute inset-0 grid place-items-center">
          <EmptyStateCard
            icon={CanvasGlyph}
            className="pointer-events-auto bg-canvas-panel!"
            title="This canvas couldn't open."
            description="Try opening it again."
            action={<Button label="Try again" size="sm" variant="secondary" onClick={() => void view.retry()} />}
          />
        </div>
      </>
    );
  if (view.state === "reconnecting")
    return (
      <div className="absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-pill border border-border bg-canvas-panel px-3 py-2 shadow-canvas-panel">
        <LoadingIndicator
          label="Reconnecting to the canvas engine…"
          labelClassName="type-caption text-muted-foreground"
        />
      </div>
    );
  if (view.diskConflict?.files.length)
    return (
      <ErrorNotice
        persistent
        title={`${tab.title} changed on disk.`}
        action={{ label: "Keep mine", onClick: () => view.resolveConflict("keep_mine") }}
        secondaryAction={{ label: "Load from disk", onClick: () => view.resolveConflict("load_disk") }}
      />
    );
  if (
    view.editor?.graph.getChildren(view.editor.state.currentPageId).length === 0
  )
    return (
      <>
        <div className="pointer-events-none absolute inset-x-3 top-14 bottom-16 grid place-items-center overflow-y-auto">
          <CanvasEmptyState onOpen={props.onOpenCanvas ? openPicker : undefined} onCompose={props.onCompose} />
        </div>
        {picker && <div className="pointer-events-auto"><CanvasOpenPicker {...picker} /></div>}
      </>
    );
  return null;
}
