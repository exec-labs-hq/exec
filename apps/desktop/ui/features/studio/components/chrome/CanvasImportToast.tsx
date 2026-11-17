import { useEffect, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import type { CanvasImportToastData } from '../../model/import-notice.js';
import { ChromeButton } from './ChromeButton.js';

const AUTO_DISMISS_MS = 8_000;

/**
 * Floating Astryx toast for image import limits, format errors, and partial-batch skips.
 * Rendered outside hidden-chrome guards so keyboard/drop/paste feedback is always visible.
 */
export function CanvasImportToast({
  toast,
  onDismiss,
}: {
  toast: CanvasImportToastData | null;
  onDismiss?: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;

  useEffect(() => {
    setHovered(false);
    setFocused(false);
  }, [toast?.id]);

  useEffect(() => {
    if (!toast || !onDismiss || paused) return;
    const timer = window.setTimeout(() => onDismiss(), AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [toast, onDismiss, paused]);

  if (!toast) return null;

  const isWarning = toast.tone === 'warning';
  return (
    <div
      role="alert"
      aria-live="assertive"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
      className="pointer-events-auto absolute left-1/2 top-13 z-30 flex w-92 max-w-[calc(100%-24px)] -translate-x-1/2 items-start gap-2.5 rounded-card border border-border bg-floating-panel p-3 text-foreground shadow-floating transition-all duration-(--duration-wake)"
    >
      <span
        aria-hidden
        className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-sm ${
          isWarning ? 'bg-warning/15 text-warning' : 'bg-destructive/15 text-destructive'
        }`}
      >
        <AlertCircle size={14} />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <p className="type-button text-foreground">{toast.title}</p>
          {toast.badge && (
            <span className="rounded-sm border border-border bg-muted px-1.5 py-0.5 type-hint text-muted-foreground">
              {toast.badge}
            </span>
          )}
        </div>
        <p className="type-caption text-muted-foreground">{toast.description}</p>
      </div>
      {onDismiss && (
        <ChromeButton
          size="compact"
          aria-label="Dismiss"
          tooltip="Dismiss"
          onClick={onDismiss}
        >
          <X size={13} />
        </ChromeButton>
      )}
    </div>
  );
}
