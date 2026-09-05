/**
 * A compact option picker that matches the rest of the app.
 *
 * It exists because a native `<select>` renders an OS menu that no design token
 * reaches, so on this surface it was the one control that looked borrowed.
 * Keyboard and screen-reader behaviour is provided by a real listbox rather
 * than reimplemented.
 *
 * The list is a portal positioned against the trigger's box, because this
 * control lives inside a scrolling rail whose collapsible groups clip their
 * own content. An in-flow menu was cut off there, and "open upwards" was the
 * workaround. A menu opens downwards, the way every menu on the platform does,
 * and only flips up when the space below genuinely cannot hold it.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@astryxdesign/core/Icon";
import { CheckGlyph, ChevronDownGlyph } from "../../../shared/icons.js";

/** Room the list asks for before it starts scrolling its own options. */
const MENU_MAX_HEIGHT = 240;
const MENU_MIN_WIDTH = 180;
const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 4;

interface MenuBox {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
}

/**
 * Place the list under the trigger, flipping above it only when below cannot
 * hold a usable list, and always keeping it inside the window.
 */
function placeMenu(trigger: DOMRect, align: "start" | "end"): MenuBox {
  const width = Math.max(MENU_MIN_WIDTH, trigger.width);
  const below = window.innerHeight - trigger.bottom - TRIGGER_GAP - VIEWPORT_MARGIN;
  const above = trigger.top - TRIGGER_GAP - VIEWPORT_MARGIN;
  const flip = below < Math.min(MENU_MAX_HEIGHT, above) && above > below;
  const maxHeight = Math.max(96, Math.min(MENU_MAX_HEIGHT, flip ? above : below));
  const preferredLeft = align === "end" ? trigger.right - width : trigger.left;
  return {
    width,
    maxHeight,
    left: Math.max(
      VIEWPORT_MARGIN,
      Math.min(preferredLeft, window.innerWidth - width - VIEWPORT_MARGIN),
    ),
    top: flip ? trigger.top - TRIGGER_GAP - maxHeight : trigger.bottom + TRIGGER_GAP,
  };
}

export interface PlanSelectOption {
  value: string;
  label: string;
}

export function PlanSelect({
  label,
  value,
  options,
  placeholder,
  isDisabled = false,
  align = "start",
  onChange,
}: {
  /** Accessible name; never rendered, since the value is the visible text. */
  label: string;
  value: string;
  options: PlanSelectOption[];
  placeholder: string;
  isDisabled?: boolean;
  /** Which trigger edge the list lines up with. */
  align?: "start" | "end";
  onChange: (value: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [box, setBox] = useState<MenuBox | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const selected = options.find((option) => option.value === value);

  // Measured before paint, so the list never appears in the wrong place first.
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (trigger) setBox(placeMenu(trigger.getBoundingClientRect(), align));
  }, [align, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    // The list is anchored to a box that scrolling invalidates. Closing is the
    // honest answer: a menu that drifts away from its control is worse.
    const close = (): void => setOpen(false);
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={isDisabled || options.length === 0}
        onClick={() => setOpen((current) => !current)}
        // Square corners and a full-height fill: the trigger is one half of a
        // joined control, so its hover has to read as that half lighting up,
        // not as a small pill floating inside a box.
        className={
          "flex h-7 w-full min-w-0 items-center gap-1 px-1.5 text-[11px] transition-colors duration-(--duration-fast) "
          + "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-50 disabled:hover:bg-transparent "
          + (open ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")
        }
      >
        <span className="min-w-0 flex-1 truncate text-left">{selected?.label ?? placeholder}</span>
        <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
      </button>
      {open && box && createPortal(
        <ul
          ref={menuRef}
          role="listbox"
          aria-label={label}
          style={{ left: box.left, top: box.top, width: box.width, maxHeight: box.maxHeight }}
          className="fixed z-[80] overflow-y-auto rounded-card border border-border-strong bg-card p-1"
        >
          {options.map((option) => (
            <li key={option.value}>
              <button
                type="button"
                role="option"
                aria-selected={option.value === value}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                className="flex w-full items-center gap-1.5 rounded-sm px-2 py-1.5 text-left text-[11.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {option.value === value && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
              </button>
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </div>
  );
}
