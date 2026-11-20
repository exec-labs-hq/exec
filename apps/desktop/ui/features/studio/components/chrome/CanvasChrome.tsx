import { useLayoutEffect, useRef, useState } from "react";
import { Activity, ExternalLink, SlidersHorizontal } from "lucide-react";
import type { CanvasChromeProps } from "../../model/chrome.js";
import { visiblePanels } from "../../runtime/canvas-panels.js";
import { useCanEdit } from "../../runtime/useLiveSession.js";
import { useEditorRevision } from "../../runtime/useEditorRevision.js";
import { useExportActivity } from "../../runtime/useExportActivity.js";
import { ActivityPanel } from "../panels/ActivityPanel.js";
import { LayersPanel } from "../panels/LayersPanel.js";
import { CanvasInspector } from "../panels/CanvasInspector.js";
import { CanvasToolbar } from "./CanvasToolbar.js";
import { CanvasZoom } from "./CanvasZoom.js";
import { CanvasPresets } from "./CanvasPresets.js";
import { CanvasPaneStatus } from "./CanvasPaneStatus.js";
import { CanvasTitle } from "./CanvasTitle.js";
import { CanvasContextMenu } from "./CanvasContextMenu.js";
import { CanvasFileStatus } from "./CanvasFileStatus.js";
import { CanvasImportToast } from "./CanvasImportToast.js";
import { ExportScope } from "../../runtime/export-scope.js";
import { ChromeButton } from "./ChromeButton.js";
import { CHROME_BAR } from "./chrome-bar.js";
import { TimelineToggle } from "../../timeline/public.js";
/** One native file-action owner per canvas: the inspector, the menus and the title all start through it. */
export function CanvasChrome(props: CanvasChromeProps) {
  const projectId = String(props.view.project?.meta.get("id") ?? "");
  return (
    <ExportScope projectId={projectId}>
      <CanvasChromeBody {...props} />
    </ExportScope>
  );
}
function CanvasChromeBody(props: CanvasChromeProps) {
  const root = useRef<HTMLDivElement>(null);
  const getCanEdit = useCanEdit(props.tab); // render-only lookup, read at call time
  useEditorRevision(props.view.editor);
  useExportActivity(props.tab.projectId);
  const [width, setWidth] = useState(960);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  // The preference lives in the window-wide store (default: hidden); the pane width decides what actually fits.
  const shown = visiblePanels(props.panels, width);
  const compact = width < 580;
  const report = useRef(props.onObstaclesChange);
  report.current = props.onObstaclesChange;
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const measure = () => {
      const pane = node.getBoundingClientRect();
      if (pane.width) setWidth(pane.width);
      report.current(
        props.hidden
          ? []
          : [...node.querySelectorAll<HTMLElement>("[data-canvas-obstacle]")]
              .filter((item) => item.getBoundingClientRect().width > 0)
              .map((item) => {
                const rect = item.getBoundingClientRect();
                return {
                  x: rect.left - pane.left,
                  y: rect.top - pane.top,
                  width: rect.width,
                  height: rect.height,
                };
              }),
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const item of node.querySelectorAll("[data-canvas-obstacle]"))
      observer.observe(item);
    measure();
    return () => {
      observer.disconnect();
      report.current([]);
    };
  }, [props.hidden, shown.left, shown.inspector, width, toolsOpen, activityOpen, props.view.editor]);
  const editor = props.view.editor;
  return (
    <div
      ref={root}
      className="pointer-events-none absolute inset-0 text-foreground"
      aria-label="Canvas chrome"
    >
      <CanvasPaneStatus {...props} />
      {!props.hidden && (
        <>
          <div
            data-canvas-obstacle
            className="pointer-events-auto absolute left-3 top-3"
          >
            <CanvasTitle {...props} />
          </div>
          <div
            data-canvas-obstacle
            className={`pointer-events-auto absolute right-3 top-3 ${CHROME_BAR}`}
          >
            {compact && <CanvasZoom view={props.view} compact />}
            {props.onOpenWindow && (
              <ChromeButton
                size="barIcon"
                aria-label="Open in new window"
                tooltip="Pop out"
                onClick={props.onOpenWindow}
              >
                <ExternalLink size={16} />
              </ChromeButton>
            )}
            <ChromeButton
              size="barIcon"
              aria-label="Activity panel"
              aria-pressed={activityOpen}
              tooltip="Activity"
              tone={activityOpen ? "pressed" : "quiet"}
              onClick={() => setActivityOpen((v) => !v)}
            >
              <Activity size={16} />
            </ChromeButton>
            <ChromeButton
              size="barIcon"
              aria-label="Inspector panel"
              aria-pressed={props.panels.inspector}
              tooltip="Inspector"
              tone={props.panels.inspector ? "pressed" : "quiet"}
              onClick={() => props.onTogglePanel("inspector")}
            >
              <SlidersHorizontal size={16} />
            </ChromeButton>
          </div>
          {activityOpen && (
            <div
              data-canvas-obstacle
              className="pointer-events-auto absolute right-3 top-13 z-20 flex flex-col"
            >
              <ActivityPanel projectId={props.tab.projectId} project={props.view.project} />
            </div>
          )}
          {editor && shown.left && (
            <div
              data-canvas-obstacle
              className="pointer-events-auto absolute left-3 top-13 flex w-60 flex-col overflow-hidden rounded-card border border-border bg-canvas-panel shadow-canvas-panel"
              style={{ maxHeight: `calc(100% - ${props.bottomInset + 124}px)` }}
            >
              <LayersPanel editor={editor} project={props.view.project} getCanEdit={getCanEdit} />
            </div>
          )}
          {editor && shown.inspector && (
            <div
              data-canvas-obstacle
              className="pointer-events-auto absolute right-3 top-13 flex w-66 flex-col"
              style={{ maxHeight: `calc(100% - ${props.bottomInset + 124}px)` }}
            >
              <CanvasInspector {...props} />
            </div>
          )}
          <div
            className="pointer-events-none absolute inset-x-3 top-13"
            style={{ bottom: props.bottomInset + 12 }}
          >
            <CanvasToolbar {...props} getCanEdit={getCanEdit} narrow={width < 350} onOptionsVisibilityChange={setToolsOpen} />
          </div>
          {!compact && <div
            data-canvas-obstacle
            className="pointer-events-auto absolute right-3 flex items-center gap-1.5"
            style={{ bottom: props.bottomInset + 12 }}
          >
            <TimelineToggle
              project={props.view.project}
              open={props.timelineOpen ?? false}
              onToggle={props.onToggleTimeline}
            />
            <CanvasZoom view={props.view} />
          </div>}
          <div className="pointer-events-auto">
            <CanvasPresets {...props} getCanEdit={getCanEdit} />
            <CanvasContextMenu {...props} getCanEdit={getCanEdit} />
          </div>
        </>
      )}
      <CanvasImportToast toast={props.importToast ?? null} onDismiss={props.onDismissImportToast} />
      <CanvasFileStatus offset={Boolean(props.importToast)} />
      {props.view.saveError && (
        <p
          role="alert"
          className="pointer-events-auto absolute left-1/2 top-13 -translate-x-1/2 rounded-card border border-border bg-canvas-panel p-2 type-caption text-destructive shadow-canvas-panel"
        >
          This canvas could not be saved. Try again.
        </p>
      )}
    </div>
  );
}
