/**
 * Contents, for windows too narrow to show the rail.
 *
 * Below the rail's breakpoint the Contents group goes with it, and navigation
 * would simply disappear. Rather than introduce a second navigation model for
 * narrow windows, the same rows move into a dropdown in the header: same
 * ordering, same nesting, same active state, same jump.
 *
 * It hides itself at the rail's own breakpoint, so the two are never both on
 * screen offering the same list. Owning that rule here rather than at the call
 * site is what keeps the two from drifting apart when one of them moves.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import { ChevronDownGlyph } from "../../../shared/icons.js";
import type { CanvasHeading } from "../../editor/canvas/index.js";
import { PlanContents } from "./PlanContents.js";

export function PlanContentsMenu({
  headings,
  activeHeading,
  onSelectHeading,
}: {
  headings: readonly CanvasHeading[];
  activeHeading: string | null;
  onSelectHeading: (address: string) => void;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();

  // A plan with no headings has nothing to navigate, and a trigger that opens
  // an empty sheet is worse than no trigger.
  const hasHeadings = headings.some((heading) => heading.level <= 3 && heading.text);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setOpen(false);
      // Focus goes back where it came from, so Escape does not strand the
      // keyboard at the top of the document.
      triggerRef.current?.focus();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!hasHeadings) return null;

  return (
    <div ref={containerRef} className="relative min-[980px]:hidden">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((current) => !current)}
        className="flex h-7 items-center gap-1 rounded-compact-control px-2 type-button text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        <span>Contents</span>
        <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
      </button>
      {open && (
        <div
          id={menuId}
          className="absolute right-0 top-full z-40 mt-1 max-h-[60vh] w-[248px] overflow-y-auto rounded-card border border-border bg-popover p-1.5 shadow-floating"
        >
          <PlanContents
            headings={headings}
            activeAddress={activeHeading}
            onSelect={(address) => {
              onSelectHeading(address);
              setOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
