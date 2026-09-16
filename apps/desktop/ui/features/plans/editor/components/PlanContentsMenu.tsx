import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import type { CanvasHeading } from '../../../workspace/documents/canvas/public.js';
import { PlanContents } from './PlanContents.js';

/** Compact Contents control used only while the desktop Plan rail is hidden. */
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
  const hasHeadings = headings.some((heading) => heading.level <= 3 && heading.text);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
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
