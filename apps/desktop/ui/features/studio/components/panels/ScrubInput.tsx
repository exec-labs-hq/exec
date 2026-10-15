import { useRef } from "react";
import type { FieldModel } from "../../model/field-model.js";
/** The scrub label plus expression input shared by every numeric inspector field. */
export function ScrubInput({
  label,
  model,
  getCanEdit,
}: {
  label: string;
  model: FieldModel;
  getCanEdit: () => boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; value: number } | null>(null);
  return (
    <label className="flex h-7 min-w-0 items-center gap-1 rounded-sm bg-muted px-2 type-caption text-muted-foreground focus-within:ring-1 focus-within:ring-ring/70">
      <span
        className="shrink-0 cursor-ew-resize select-none whitespace-nowrap"
        onPointerDown={(event) => {
          if (!getCanEdit()) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, value: model.value };
          model.begin();
        }}
        onPointerMove={(event) => {
          if (drag.current)
            model.change(
              String(
                drag.current.value +
                  (event.clientX - drag.current.x) *
                    (event.shiftKey ? 10 : event.altKey ? 0.1 : 1),
              ),
            );
        }}
        onPointerUp={() => {
          if (drag.current) {
            drag.current = null;
            model.commit();
          }
        }}
        onPointerCancel={() => {
          drag.current = null;
          model.cancel();
        }}
      >
        {label}
      </span>
      <input
        ref={input}
        aria-label={label}
        aria-invalid={model.invalid}
        disabled={!getCanEdit()}
        value={model.text}
        placeholder={model.mixed ? "Mixed" : undefined}
        onFocus={() => model.begin()}
        onChange={(event) => model.change(event.target.value)}
        onBlur={() => model.commit()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            model.cancel();
            input.current?.blur();
          } else if (event.key === "Enter") {
            event.preventDefault();
            model.commit();
            input.current?.blur();
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            model.step(event.key === "ArrowUp" ? 1 : -1, event);
          }
        }}
        className="h-full w-full min-w-0 bg-transparent text-foreground tabular-nums outline-none placeholder:text-muted-foreground disabled:opacity-40"
      />
    </label>
  );
}
