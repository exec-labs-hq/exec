import { useEffect, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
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
  const [target, setTarget] = useState({ title: props.title, description: props.description,
    primary: props.action?.onClick, secondary: props.secondaryAction?.onClick, generation: 0 });
  if (target.title !== props.title || target.description !== props.description
      || target.primary !== props.action?.onClick || target.secondary !== props.secondaryAction?.onClick) {
    setTarget({ title: props.title, description: props.description, primary: props.action?.onClick,
      secondary: props.secondaryAction?.onClick, generation: target.generation + 1 });
  }
  // A new target also resets the Buttons' pending transitions, not only our feedback.
  return <ErrorNoticeSurface key={target.generation} {...props} />;
}

function ErrorNoticeSurface({
  title, description, status = 'error', action, secondaryAction, onDismiss, className = '',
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
    try { await next.onClick(); }
    catch {
      if (activeFlight.current === flight) setActionError(next.failureMessage ?? "That didn't work. Try again.");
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
  return (
    <div
      data-error-notice
      className={`min-w-0 rounded-card border border-border bg-card text-card-foreground ${className}`}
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
      <Banner
        status={actionError ? 'error' : status}
        title={title}
        description={actionError ? <>{description}<p className="mt-1 font-medium">{actionError}</p></> : description}
        container="card"
        endContent={(action || secondaryAction || onDismiss) ? (
          <div className="flex flex-wrap items-center gap-2">
            {[action, secondaryAction].map((next, index) => next && <Button key={index}
              label={next.label} size="sm" variant="secondary"
              isDisabled={activeAction !== null && activeAction !== index}
              clickAction={() => runAction(next, index)} />)}
            {onDismiss && <button
              type="button"
              aria-label={`Dismiss ${title}`}
              title="Dismiss notification"
              onClick={dismiss}
              className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            ><Icon icon={XGlyph} size="xsm" color="inherit" /></button>}
          </div>
        ) : undefined}
      />
    </div>
  );
}
