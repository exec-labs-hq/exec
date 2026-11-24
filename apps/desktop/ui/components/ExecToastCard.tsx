import { AlertCircle, Info } from 'lucide-react';
import { Icon } from '@astryxdesign/core/Icon';
import { XGlyph } from './icons/index.js';

export interface ExecToastCardAction {
  label: string;
  onClick: () => void;
  busy?: boolean;
  disabled?: boolean;
  primary?: boolean;
}

export interface ExecToastCardProps {
  tone: 'error' | 'warning' | 'info';
  title: string;
  description?: string;
  actionError?: string | null;
  actions?: readonly ExecToastCardAction[];
  showDismiss?: boolean;
  dismissAriaLabel?: string;
  onDismiss?: () => void;
  onFocusCapture?: React.FocusEventHandler<HTMLDivElement>;
  onPointerDownCapture?: React.PointerEventHandler<HTMLDivElement>;
}

/**
 * Shared Exec Toast card surface.
 * Unified floating-panel surface with soft status badge, compact single-line height
 * when actionless, and seamless bottom-right action buttons with no divider or band.
 */
export function ExecToastCard({
  tone,
  title,
  description,
  actionError,
  actions = [],
  showDismiss = true,
  dismissAriaLabel,
  onDismiss,
  onFocusCapture,
  onPointerDownCapture,
}: ExecToastCardProps): React.JSX.Element {
  const hasActions = actions.length > 0;
  const cleanDesc = description && description !== title ? description : '';

  return (
    <div
      data-exec-toast={tone}
      className="flex w-full min-w-0 flex-col"
      onFocusCapture={onFocusCapture}
      onPointerDownCapture={onPointerDownCapture}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && showDismiss && onDismiss) {
          event.preventDefault();
          event.stopPropagation();
          onDismiss();
        }
      }}
    >
      <div className="flex w-full min-w-0 items-start gap-2.5">
        <span
          aria-hidden="true"
          className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm ${
            tone === 'warning'
              ? 'bg-warning/15 text-warning'
              : tone === 'info'
                ? 'bg-primary/15 text-primary'
                : 'bg-destructive/15 text-destructive'
          }`}
        >
          {tone === 'info' ? <Info size={13} strokeWidth={2} /> : <AlertCircle size={13} strokeWidth={2} />}
        </span>

        <div className="min-w-0 flex-1">
          <p className="min-w-0 break-words text-[13px] font-medium leading-[18px] text-foreground">
            {title}
          </p>
          {cleanDesc && (
            <p className="mt-0.5 min-w-0 break-words text-[12px] leading-[16.5px] text-muted-foreground">
              {cleanDesc}
            </p>
          )}
          {actionError && (
            <p className="mt-1 min-w-0 break-words text-[12px] font-medium leading-[16px] text-destructive">
              {actionError}
            </p>
          )}
        </div>

        {showDismiss && onDismiss && (
          <button
            type="button"
            aria-label={dismissAriaLabel ?? `Dismiss ${title}`}
            title="Dismiss notification"
            onClick={onDismiss}
            className="-mt-0.5 -mr-1 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
          >
            <Icon icon={XGlyph} size="xsm" color="inherit" />
          </button>
        )}
      </div>

      {hasActions && (
        <div className="mt-3 flex items-center justify-end gap-1.5">
          {actions.map((item, index) => (
            <button
              key={index}
              type="button"
              disabled={item.disabled}
              aria-busy={item.busy}
              onClick={item.onClick}
              className={`flex h-6 shrink-0 items-center gap-1.5 rounded-sm border px-2.5 text-[12px] font-medium transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-45 ${
                item.primary
                  ? 'border-border-strong bg-muted text-foreground hover:bg-(--accent)'
                  : 'border-border bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              {item.busy && (
                <span
                  aria-hidden="true"
                  className="size-3 animate-spin rounded-pill border border-current border-t-transparent"
                />
              )}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
