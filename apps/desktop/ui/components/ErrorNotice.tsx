import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ErrorGlyph, InfoGlyph, WarningGlyph, XGlyph } from './icons/index.js';

export interface ErrorNoticeAction {
  label: string;
  onClick: () => void | Promise<void>;
  failureMessage?: string;
}

export interface ErrorNoticeProps {
  title: string;
  description?: string;
  status?: 'error' | 'warning' | 'info';
  action?: ErrorNoticeAction;
  secondaryAction?: ErrorNoticeAction;
  onDismiss?: () => void;
  className?: string;
  /**
   * Toasts float at the bottom-right and auto-dismiss. Inline keeps the
   * notice in flow for unrecoverable global recovery surfaces.
   */
  placement?: 'toast' | 'inline';
}

const TOAST_AUTO_DISMISS_MS = 8_000;

/** Scoped recovery notice. The caller owns retries; dismissal clears only the notice. */
export function ErrorNotice(props: ErrorNoticeProps): React.JSX.Element {
  const [target, setTarget] = useState({
    title: props.title,
    description: props.description,
    primary: props.action?.onClick,
    secondary: props.secondaryAction?.onClick,
    generation: 0,
  });
  if (
    target.title !== props.title
    || target.description !== props.description
    || target.primary !== props.action?.onClick
    || target.secondary !== props.secondaryAction?.onClick
  ) {
    setTarget({
      title: props.title,
      description: props.description,
      primary: props.action?.onClick,
      secondary: props.secondaryAction?.onClick,
      generation: target.generation + 1,
    });
  }
  return <ErrorNoticeSurface key={target.generation} {...props} />;
}

function statusIcon(status: 'error' | 'warning' | 'info'): { glyph: typeof ErrorGlyph; className: string; chipClassName: string } {
  switch (status) {
    case 'warning':
      return { glyph: WarningGlyph, className: 'text-warning', chipClassName: 'bg-warning/15 text-warning' };
    case 'info':
      return { glyph: InfoGlyph, className: 'text-primary', chipClassName: 'bg-primary/15 text-primary' };
    default:
      return { glyph: ErrorGlyph, className: 'text-destructive', chipClassName: 'bg-destructive/15 text-destructive' };
  }
}

function ErrorNoticeSurface({
  title,
  description,
  status = 'error',
  action,
  secondaryAction,
  onDismiss,
  className = '',
  placement = 'toast',
}: ErrorNoticeProps): React.JSX.Element {
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<number | null>(null);
  const [hidden, setHidden] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const activeFlight = useRef<symbol | null>(null);
  const focusOrigin = useRef<HTMLElement | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  useEffect(() => () => { activeFlight.current = null; }, []);

  const dismiss = (): void => {
    setHidden(true);
    onDismissRef.current?.();
    if (focusOrigin.current?.isConnected) focusOrigin.current.focus();
  };

  const isToast = placement === 'toast';
  const hasActions = action !== undefined || secondaryAction !== undefined;
  const paused = hovered || focused;

  useEffect(() => {
    if (!isToast || hasActions || paused || hidden) return;
    const timer = window.setTimeout(() => dismiss(), TOAST_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [isToast, hasActions, paused, hidden]);

  const runAction = async (next: ErrorNoticeAction, index: number) => {
    if (activeFlight.current !== null) return;
    const flight = Symbol('notice-action');
    activeFlight.current = flight;
    setActiveAction(index);
    setActionError(null);
    try {
      await next.onClick();
    } catch {
      if (activeFlight.current === flight) {
        setActionError(next.failureMessage ?? "That didn't work. Try again.");
      }
    } finally {
      if (activeFlight.current === flight) {
        activeFlight.current = null;
        setActiveAction(null);
      }
    }
  };

  if (isToast && hidden) return <></>;

  const effectiveStatus = actionError ? 'error' : status;
  const icon = statusIcon(effectiveStatus);
  const borderClass = 'border-border';

  const actions = (
    <>
      {[action, secondaryAction].map((next, index) => next && (
        <button
          key={index}
          type="button"
          disabled={activeAction !== null}
          aria-busy={activeAction === index}
          onClick={() => void runAction(next, index)}
          className="flex h-6 shrink-0 items-center gap-1.5 rounded-sm border border-border-strong bg-muted px-2.5 text-[12px] font-medium text-foreground transition-colors duration-(--duration-fast) interactive-surface hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-45"
        >
          {activeAction === index && <span aria-hidden="true" className="size-3 animate-spin rounded-pill border border-current border-t-transparent" />}
          {next.label}
        </button>
      ))}
    </>
  );

  const dismissButton = (
    <button
      type="button"
      aria-label={`Dismiss ${title}`}
      title="Dismiss notification"
      onClick={dismiss}
      className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
    >
      <Icon icon={XGlyph} size="xsm" color="inherit" />
    </button>
  );

  if (!isToast) {
    return (
      <div
        data-error-notice
        role="alert"
        className={`flex min-w-0 items-start gap-2.5 rounded-card border ${borderClass} bg-card px-3.5 py-2.5 text-card-foreground shadow-inset-hairline ${className}`}
        onFocusCapture={(event) => {
          if (event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) {
            focusOrigin.current = event.relatedTarget;
          }
        }}
        onPointerDownCapture={(event) => {
          if (document.activeElement instanceof HTMLElement && !event.currentTarget.contains(document.activeElement)) {
            focusOrigin.current = document.activeElement;
          }
        }}
      >
        <span aria-hidden="true" className={`flex size-6 shrink-0 items-center justify-center ${icon.className}`}>
          <Icon icon={icon.glyph} size="md" color="inherit" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="min-w-0 break-words text-[13px] font-medium leading-snug text-foreground">{title}</p>
          {description && (
            <p className="mt-0.5 min-w-0 break-words text-[12.5px] leading-snug text-muted-foreground">{description}</p>
          )}
          {actionError && (
            <p className="mt-1 min-w-0 break-words text-[12px] font-medium leading-snug text-destructive">{actionError}</p>
          )}
        </div>
        {(action || secondaryAction || onDismiss) && (
          <div className="flex shrink-0 items-center gap-1.5 self-center">
            {actions}
            {onDismiss && dismissButton}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-error-notice
      role="alert"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={(event) => {
        setFocused(true);
        if (event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) {
          focusOrigin.current = event.relatedTarget;
        }
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
      onPointerDownCapture={(event) => {
        if (document.activeElement instanceof HTMLElement && !event.currentTarget.contains(document.activeElement)) {
          focusOrigin.current = document.activeElement;
        }
      }}
      className={`fixed bottom-4 right-4 z-50 flex w-[360px] max-w-[calc(100vw-32px)] min-w-0 items-start gap-3 rounded-card border ${borderClass} bg-floating-panel p-3.5 pr-2.5 text-foreground shadow-floating transition-all duration-(--duration-wake) ${className}`}
    >
      <span aria-hidden="true" className={`flex size-8 shrink-0 items-center justify-center rounded-sm ${icon.chipClassName}`}>
        <Icon icon={icon.glyph} size="md" color="inherit" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="min-w-0 break-words text-[13px] font-medium leading-snug text-foreground">{title}</p>
        {description && (
          <p className="mt-0.5 min-w-0 break-words text-[12.5px] leading-snug text-muted-foreground">{description}</p>
        )}
        {actionError && (
          <p className="mt-1 min-w-0 break-words text-[12px] font-medium leading-snug text-destructive">{actionError}</p>
        )}
        {(action || secondaryAction) && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {actions}
          </div>
        )}
      </div>
      {dismissButton}
    </div>
  );
}
