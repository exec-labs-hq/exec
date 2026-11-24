import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { XGlyph } from './icons/index.js';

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
}

/** Opaque, controlled recovery notice. The caller owns retries and dismissal. */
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

function statusDotClass(status: 'error' | 'warning' | 'info'): string {
  switch (status) {
    case 'warning':
      return 'bg-warning ring-warning/15';
    case 'info':
      return 'bg-primary ring-primary/15';
    default:
      return 'bg-destructive ring-destructive/15';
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
}: ErrorNoticeProps): React.JSX.Element {
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<number | null>(null);
  const activeFlight = useRef<symbol | null>(null);
  const focusOrigin = useRef<HTMLElement | null>(null);
  useEffect(() => () => { activeFlight.current = null; }, []);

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

  const dismiss = () => {
    onDismiss?.();
    if (focusOrigin.current?.isConnected) focusOrigin.current.focus();
  };

  const effectiveStatus = actionError ? 'error' : status;
  const borderClass = effectiveStatus === 'error'
    ? 'border-destructive/20'
    : effectiveStatus === 'warning'
      ? 'border-warning/25'
      : 'border-border-strong';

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
      <span
        aria-hidden="true"
        className={`mt-[6px] size-2 shrink-0 rounded-pill ring-4 ${statusDotClass(effectiveStatus)}`}
      />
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
          {onDismiss && (
            <button
              type="button"
              aria-label={`Dismiss ${title}`}
              title="Dismiss notification"
              onClick={dismiss}
              className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
            >
              <Icon icon={XGlyph} size="xsm" color="inherit" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
