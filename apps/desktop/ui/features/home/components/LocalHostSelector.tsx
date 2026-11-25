import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';

import { LaptopGlyph, NewGlyph } from '../../../components/icons/index.js';
import { getLocalHostname } from '../../../platform/tauri/app.js';

export interface LocalHostSelectorProps {
  className?: string;
  defaultOpen?: boolean;
}

/**
 * Display for the local computer name with a popover to connect new hosts.
 * Renders in the composer toolbar on the Home canvas.
 */
export function LocalHostSelector({
  className = '',
  defaultOpen = false,
}: LocalHostSelectorProps): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  const [hostname, setHostname] = useState('Abduls-MacBook-Pro.local');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void getLocalHostname().then((name) => {
      if (!cancelled && name) {
        setHostname(name);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className={`relative shrink-0 ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="flex h-6 items-center gap-1.5 rounded-sm bg-card/90 px-1.5 border border-border-strong text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Local computer: ${hostname}`}
        title={`This Mac - ${hostname}`}
      >
        <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
        <Icon icon={LaptopGlyph} size="xsm" color="inherit" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Host connection"
          className="absolute top-[calc(100%+8px)] left-0 z-50 w-[232px] overflow-hidden rounded-card border border-border-strong bg-card/95 p-1.5 shadow-floating backdrop-blur-2xl"
        >
          <div className="px-1.5 pt-0.5 pb-1 text-[11px] font-medium text-muted-foreground">
            Local
          </div>
          <div className="flex items-center gap-1.5 rounded-sm bg-muted/70 px-2 py-1.5 text-[12px] text-foreground">
            <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
            <span className="font-semibold text-foreground">This Mac</span>{' '}
            <span className="text-muted-foreground/60">-</span>{' '}
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{hostname}</span>
          </div>
          <div className="-mx-1.5 my-1.5 border-t border-border" />
          <EmptyStateCard
            variant="slot"
            icon={NewGlyph}
            title="Connect new host"
            description="Coming soon"
            ariaLabel="Connect new host (coming soon)"
          />
        </div>
      )}
    </div>
  );
}
