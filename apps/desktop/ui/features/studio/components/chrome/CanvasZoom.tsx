import { useState } from "react";
import type { CanvasChromeProps } from "../../model/chrome.js";
import { useEditorRevision } from "../../runtime/useEditorRevision.js";
import { ChromeButton } from "./ChromeButton.js";
import { CHROME_BAR } from "./chrome-bar.js";
export function CanvasZoom({ view }: Pick<CanvasChromeProps, "view">) {
  const { editor } = view;
  useEditorRevision(editor, { viewport: true });
  const [open, setOpen] = useState(false);
  if (!editor) return null;
  const actions = [
    ["Zoom in", () => editor.zoomToLevel(editor.state.zoom * 1.25), "Zoom in"],
    ["Zoom out", () => editor.zoomToLevel(editor.state.zoom / 1.25), "Zoom out"],
    ["Zoom to fit", editor.zoomToFit, "Fit"],
    ["Zoom to selection", editor.zoomToSelection, "Selection"],
    ...([0.5, 1, 2] as const).map(
      (level) => [`${level * 100}%`, () => editor.zoomToLevel(level), `${level * 100}%`] as const,
    ),
  ] as const;
  return (
    <div className={`relative ${CHROME_BAR}`}>
      <ChromeButton
        size="barText"
        tooltip="Zoom"
        aria-label="Canvas zoom"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {Math.round(editor.state.zoom * 100)}%
      </ChromeButton>
      {open && (
        <div
          role="group"
          aria-label="Zoom options"
          className="absolute bottom-full right-0 mb-2 w-44 rounded-card border border-border bg-floating-panel p-1 shadow-floating"
        >
          {actions.map(([label, run, tip]) => (
            <ChromeButton
              key={label}
              size="barText"
              tooltip={tip}
              className="w-full justify-start"
              onClick={() => {
                run();
                setOpen(false);
              }}
            >
              {label}
            </ChromeButton>
          ))}
        </div>
      )}
    </div>
  );
}
