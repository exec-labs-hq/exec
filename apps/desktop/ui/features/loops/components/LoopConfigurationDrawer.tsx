import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { XGlyph } from '../../../components/icons/index.js';
import type { LoopConfigurationProps } from '../model/loop-configuration.js';
import { LoopConfigurationForm } from './LoopConfigurationForm.js';

/** An accessible drawer that preserves the Loops home context beneath it. */
export function LoopConfigurationDrawer(props: LoopConfigurationProps): React.JSX.Element {
  const { heading, onCancel } = props;
  const panel = useRef<HTMLElement>(null);
  const closeTimer = useRef<number | null>(null);
  const closing = useRef(false);
  const [open, setOpen] = useState(false);
  const finishClose = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    setOpen(false);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    closeTimer.current = window.setTimeout(onCancel, reduced ? 0 : 320);
  }, [onCancel]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const frame = window.requestAnimationFrame(() => {
      setOpen(true);
      window.requestAnimationFrame(() => panel.current?.querySelector<HTMLInputElement>('#loop-name')?.focus());
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      previous?.focus();
    };
  }, []);

  return (
    <div className="absolute inset-0 z-[60] flex justify-end overflow-hidden">
      <div aria-hidden="true" className={`absolute inset-0 bg-background/70 transition-opacity duration-(--duration-medium) ${open ? 'opacity-100' : 'opacity-0'}`} onClick={finishClose} />
      <aside
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        className={`relative h-full w-full max-w-[620px] overflow-auto border-l border-border bg-background shadow-floating transition-transform duration-(--duration-dock) ease-emphasized ${open ? 'translate-x-0' : 'translate-x-full'}`}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); finishClose(); return; }
          if (event.key !== "Tab") return;
          const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }}
      >
        <button type="button" aria-label="Close Loop configuration" className="absolute right-3 top-3 z-10 flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted" onClick={finishClose}><Icon icon={XGlyph} size="xsm" color="inherit" /></button>
        <LoopConfigurationForm {...props} presentation="drawer" onCancel={finishClose} />
      </aside>
    </div>
  );
}
