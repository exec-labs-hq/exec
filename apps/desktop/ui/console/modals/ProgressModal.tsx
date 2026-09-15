/**
 * ProgressModal — compact loading overlay shown while a repository operation
 * (clone, scaffold, open) is in flight. Replaces the full form Modal so
 * the user never sees a near-full-height dialog for a three-row progress bar.
 *
 * Intentionally not using the Astryx Dialog/Layout chain so its height is
 * governed entirely by its own content — no min-height, no flex chains.
 */
import { useEffect, useState } from 'react';
import { errorMessage, type OperationSnapshot } from '../../shared/operations.js';

interface ProgressModalProps {
  open: boolean;
  operation: OperationSnapshot;
  /** Called when the user confirms cancel. */
  onCancel: () => void;
  cancelling?: boolean;
  confirmCancel?: boolean;
  onDismissConfirm?: () => void;
  /** Copy shown in the cancel-confirm inline callout. */
  cancelCopy?: string;
  /** Read-only, bounded operation stages for scaffold and install flows. */
  transcript?: string[];
}

/** Elapsed duration string: "5s" below one minute, "1m 05s" above. */
function elapsed(startedAtMs: number): string {
  const s = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1_000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

export function ProgressModal({
  open,
  operation,
  onCancel,
  cancelling = false,
  confirmCancel = false,
  onDismissConfirm,
  cancelCopy = 'The operation will stop and any incomplete files will be removed.',
  transcript = [],
}: ProgressModalProps): React.JSX.Element | null {
  const [, tick] = useState(0);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1_000);
    return () => window.clearInterval(timer);
  }, [open]);

  if (!open) return null;

  const determinate = typeof operation.percent === 'number';
  const phase = operation.phase.replaceAll('_', ' ');
  const failed = operation.state === 'failed' || operation.state === 'timed_out';
  const message = failed
    ? errorMessage(operation.terminalError, "Couldn't complete this operation. Try again.")
    : operation.message;

  return (
    /* Backdrop */
    <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label={message}>
      <div className="absolute inset-0 bg-black/40" />

      {/* Card */}
      <div className="relative w-[400px] rounded-card border border-border bg-card shadow-floating">

        {/* Header row */}
        <div className="flex items-start justify-between gap-4 px-5 pt-5">
          <p className="text-[13px] font-medium leading-snug text-foreground">
            {message}
          </p>
          <span className="shrink-0 pt-px text-[11.5px] tabular-nums text-muted-foreground">
            {elapsed(operation.startedAtMs)}
          </span>
        </div>

        {/* Progress bar */}
        <div className="px-5 pt-3">
          <div
            className="h-[3px] overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={determinate ? operation.percent : undefined}
            aria-label={message}
          >
            <div
              className={`h-full rounded-full bg-primary transition-[width] duration-(--duration-medium) ${determinate ? '' : 'w-2/5 animate-pulse'}`}
              style={determinate ? { width: `${operation.percent}%` } : undefined}
            />
          </div>
        </div>

        {transcript.length > 0 && (
          <div className="mx-5 mt-3 max-h-28 overflow-y-auto rounded-sm border border-border bg-background px-3 py-2 font-mono text-[11px] leading-5 text-muted-foreground" aria-live="polite">
            {transcript.map((line, index) => <div key={`${index}:${line}`}>› {line}</div>)}
          </div>
        )}

        {/* Phase + cancel row */}
        <div className="flex items-center justify-between px-5 pb-5 pt-2">
          <span className="text-[11px] capitalize text-muted-foreground" aria-live="polite">
            {phase}
          </span>
          <button
            type="button"
            disabled={cancelling}
            onClick={onCancel}
            className="rounded-sm px-2 py-1 text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            {cancelling ? 'Cancelling…' : 'Cancel'}
          </button>
        </div>

        {/* Inline cancel confirm */}
        {confirmCancel && (
          <div className="border-t border-border px-5 py-4">
            <p className="text-[12px] font-medium text-foreground">Cancel this operation?</p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">{cancelCopy}</p>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onDismissConfirm}
                className="rounded-sm px-3 py-1.5 text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
              >
                Keep running
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={onCancel}
                className="rounded-sm bg-destructive/10 px-3 py-1.5 text-[12px] font-medium text-destructive transition-colors duration-(--duration-fast) hover:bg-destructive/15 disabled:opacity-40"
              >
                {cancelling ? 'Stopping…' : 'Stop and close'}
              </button>
            </div>
          </div>
        )}

        {/* Terminal error */}
        {operation.terminalError && (
          <div className="border-t border-border px-5 py-4">
            <p role="alert" className="text-[12px] text-foreground">
              {errorMessage(operation.terminalError)}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
