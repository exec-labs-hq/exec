import { useRef, useState } from "react";
import { EmptyStateCard } from "../../../../components/EmptyStateCard.js";
import { LoadingIndicator } from "../../../../components/LoadingIndicator.js";
import { PillLoaderStatus } from "../../../../components/PillLoaderStatus.js";
import type { CanvasChromeProps } from "../../model/chrome.js";
import type { CanvasOpenPickerProps } from "../../model/open-picker.js";
import { useLiveSession } from "../../runtime/useLiveSession.js";
import { CanvasOpenPicker } from "./CanvasOpenPicker.js";
import { ChromeButton } from "./ChromeButton.js";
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
        <PillLoaderStatus label={`Opening ${tab.title}`} />
      </div>
    );
  if (view.state === "failed" || view.state === "missing")
    return (
      <div className="absolute inset-0 grid place-items-center">
        <EmptyStateCard
          className="pointer-events-auto bg-canvas-panel!"
          title="This canvas couldn't open."
          description="Try opening it again."
          action={
            <ChromeButton tooltip="Retry" onClick={() => void view.retry()}>
              Try again
            </ChromeButton>
          }
        />
      </div>
    );
  if (view.state === "reconnecting")
    return (
      <div className="absolute left-1/2 top-3 -translate-x-1/2 rounded-pill bg-canvas-panel px-3 py-2 shadow-canvas-panel">
        <LoadingIndicator
          label="Reconnecting to the canvas engine…"
          labelClassName="type-caption text-muted-foreground"
        />
      </div>
    );
  if (view.diskConflict?.files.length)
    return (
      <div
        role="alert"
        className="pointer-events-auto absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 rounded-card border border-border bg-canvas-panel p-2 shadow-canvas-panel"
      >
        <span className="type-caption">{tab.title} changed on disk.</span>
        <ChromeButton tooltip="Keep" onClick={() => void view.resolveConflict("keep_mine")}>
          Keep mine
        </ChromeButton>
        <ChromeButton tooltip="Reload" onClick={() => void view.resolveConflict("load_disk")}>
          Load from disk
        </ChromeButton>
      </div>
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
