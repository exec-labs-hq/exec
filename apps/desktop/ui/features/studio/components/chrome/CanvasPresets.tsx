import { useState } from "react";
import { canvasFramePreset } from "@exec-studio/core/exec-frame-presets";
import { ErrorNotice } from "../../../../components/ErrorNotice.js";
import type { CanvasChromeProps, CanvasPreset } from "../../model/chrome.js";
import { ChromeButton } from "./ChromeButton.js";
const presets: readonly CanvasPreset[] = [
  "desktop-1440",
  "laptop-1280",
  "tablet-834",
  "iphone-393",
  "android-412",
];
export function CanvasPresets(
  props: Pick<
    CanvasChromeProps,
    "presetsOpen" | "onDismissPresets" | "onCreatePreset" | "view"
  > & { getCanEdit: () => boolean },
) {
  const [refused, setRefused] = useState(false);
  if (!props.presetsOpen) return null;
  return (
    <section
      aria-label="Frame presets"
      className="absolute left-1/2 top-16 z-20 w-72 -translate-x-1/2 rounded-card border border-border bg-floating-panel p-2 shadow-floating"
    >
      <header className="flex items-center justify-between px-2">
        <h2 className="type-button">Start with a frame</h2>
        <ChromeButton
          aria-label="Close presets"
          tooltip="Close"
          onClick={props.onDismissPresets}
        >
          Close
        </ChromeButton>
      </header>
      {presets.map((preset) => {
        const record = canvasFramePreset(preset);
        return (
          <ChromeButton
            className="w-full justify-between!"
            key={preset}
            tooltip={record.name}
            disabled={!props.getCanEdit()}
            onClick={() => {
              if (!props.getCanEdit()) {
                setRefused(true); // keep the palette open; nothing was created
                return;
              }
              setRefused(false);
              props.onCreatePreset(preset);
              props.onDismissPresets();
            }}
          >
            <span>{record.name}</span>
            <span className="type-hint tabular-nums">
              {record.width} × {record.height}
            </span>
          </ChromeButton>
        );
      })}
      {refused && (
        <ErrorNotice
          title="This canvas can't be edited right now."
          onDismiss={() => setRefused(false)}
        />
      )}
    </section>
  );
}
