import { useState } from "react";
import type { Color } from "@exec-studio/scene-graph";
import {
  colorToCSS,
  colorToHex,
  tryParseColor,
} from "@exec-studio/scene-graph/color";
import { BLACK, WHITE } from "@exec-studio/scene-graph/constants";
import { colorHsb, colorFromHsb } from "../../model/paint-color.js";
import { ChromeButton } from "../chrome/ChromeButton.js";
export function CanvasColorPicker({
  color,
  onChange,
  onCommit,
  onCancel,
  onInvalid,
}: {
  color: Color;
  onChange: (color: Color) => void;
  onCommit: () => void;
  onCancel: () => void;
  onInvalid: () => void;
}) {
  const [current, setCurrent] = useState(color);
  const [hex, setHex] = useState(colorToHex(color));
  const [invalid, setInvalid] = useState(false);
  const hsb = colorHsb(current);
  const update = (next: Color) => {
    setCurrent(next);
    setHex(colorToHex(next));
    setInvalid(false);
    onChange(next);
  };
  const channel = (
    key: "hue" | "saturation" | "brightness" | "alpha",
    value: number,
  ) => update(colorFromHsb({ ...hsb, [key]: value }));
  const hue = colorToCSS(
    colorFromHsb({ ...hsb, saturation: 1, brightness: 1, alpha: 1 }),
  );
  const spectrum = Array.from({ length: 7 }, (_, index) =>
    colorToCSS(
      colorFromHsb({ hue: index * 60, saturation: 1, brightness: 1, alpha: 1 }),
    ),
  ).join(",");
  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width && rect.height)
      update(
        colorFromHsb({
          ...hsb,
          saturation: Math.max(
            0,
            Math.min(1, (event.clientX - rect.left) / rect.width),
          ),
          brightness: Math.max(
            0,
            Math.min(1, 1 - (event.clientY - rect.top) / rect.height),
          ),
        }),
      );
  };
  return (
    <section
      aria-label="Color picker"
      className="absolute right-0 top-full z-30 mt-1 w-60 space-y-2 rounded-card border border-border bg-floating-panel p-3 shadow-floating"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div
        role="slider"
        aria-label="Saturation and brightness"
        aria-valuenow={Math.round(hsb.saturation * 100)}
        tabIndex={0}
        className="relative h-36 touch-none rounded-sm"
        style={{
          background: `linear-gradient(to top,${colorToCSS(BLACK)},transparent),linear-gradient(to right,${colorToCSS(WHITE)},transparent),${hue}`,
        }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          point(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            point(event);
        }}
        onPointerCancel={onCancel}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 0.1 : 0.01;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            channel(
              "saturation",
              Math.max(
                0,
                Math.min(
                  1,
                  hsb.saturation + (event.key === "ArrowRight" ? step : -step),
                ),
              ),
            );
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            channel(
              "brightness",
              Math.max(
                0,
                Math.min(
                  1,
                  hsb.brightness + (event.key === "ArrowUp" ? step : -step),
                ),
              ),
            );
          }
        }}
      >
        <span
          className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-pill border border-primary-foreground ring-1 ring-border-strong"
          style={{
            left: `${hsb.saturation * 100}%`,
            top: `${(1 - hsb.brightness) * 100}%`,
          }}
        />
      </div>
      <input
        aria-label="Hue"
        type="range"
        min={0}
        max={360}
        step={1}
        value={hsb.hue}
        onChange={(event) => channel("hue", Number(event.target.value))}
        className="h-3 w-full rounded-pill"
        style={{ background: `linear-gradient(to right,${spectrum})` }}
      />
      <label className="flex items-center gap-2 type-caption">
        Alpha
        <input
          aria-label="Color alpha"
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={hsb.alpha}
          onChange={(event) => channel("alpha", Number(event.target.value))}
          className="min-w-0 flex-1"
        />
      </label>
      <input
        aria-label="Hex color"
        aria-invalid={invalid}
        value={hex}
        onChange={(event) => {
          setHex(event.target.value);
          const parsed = tryParseColor(event.target.value);
          setInvalid(!parsed);
          if (!parsed) onInvalid();
          if (parsed) {
            const next = { ...parsed, a: current.a };
            setCurrent(next);
            onChange(next);
          }
        }}
        className="h-7 w-full rounded-sm bg-muted px-2 type-caption outline-none focus:ring-1 focus:ring-ring/70"
      />
      <div className="flex justify-end gap-1">
        <ChromeButton tooltip="Cancel" onClick={onCancel}>Cancel</ChromeButton>
        <ChromeButton tooltip="Done" disabled={invalid} onClick={onCommit}>
          Done
        </ChromeButton>
      </div>
    </section>
  );
}
