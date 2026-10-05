import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { LaptopGlyph, NewGlyph } from '../../../components/icons/index.js';
import { getLocalHostname } from '../../../platform/tauri/app.js';

export interface LocalHostSelectorProps {
  className?: string;
  defaultOpen?: boolean;
  connectTooltipOpen?: boolean;
}

/**
 * Display for the local computer name with a popover to connect new hosts.
 * Renders in the composer toolbar on the Home canvas.
 */
export function LocalHostSelector({
  className = '',
  defaultOpen = false,
  connectTooltipOpen,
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
        className="flex h-7 items-center gap-2 rounded-lg bg-card/90 px-2.5 border border-border-strong text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Local computer: ${hostname}`}
        title={`This Mac • ${hostname}`}
      >
        <span className="size-2.5 shrink-0 rounded-full bg-emerald-500" />
        <Icon icon={LaptopGlyph} size="sm" color="inherit" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Host connection"
          className="absolute top-[calc(100%+8px)] left-0 z-50 w-[320px] overflow-hidden rounded-[14px] border border-border-strong bg-card/95 p-2.5 shadow-floating backdrop-blur-2xl"
        >
          <div className="px-2 pt-1 pb-2 text-[12px] font-medium text-muted-foreground">
            Local
          </div>
          <div className="flex items-center gap-2 rounded-lg bg-muted/70 px-3 py-2 text-[13px] text-foreground">
            <span className="size-2.5 shrink-0 rounded-full bg-emerald-500" />
            <span className="font-semibold text-foreground">This Mac</span>
            <span className="text-muted-foreground/60">•</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{hostname}</span>
          </div>
          <div className="-mx-2.5 my-2 border-t border-border" />
          <Tooltip
            content="Coming soon"
            hasHoverIndication={false}
            placement="below"
            isOpen={connectTooltipOpen}
          >
            <div className="w-full" title="Coming soon">
              <button
                type="button"
                disabled
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1 text-left text-[13px] text-muted-foreground/60 cursor-not-allowed"
                aria-disabled="true"
              >
                <Icon icon={NewGlyph} size="sm" color="inherit" />
                <span>Connect new host</span>
              </button>
            </div>
          </Tooltip>
        </div>
      )}
    </div>
  );
}
