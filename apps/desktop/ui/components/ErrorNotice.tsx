import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Toast, useToast } from '@astryxdesign/core/Toast';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { ExecToastCard, type ExecToastCardAction } from './ExecToastCard.js';
import {
  DEFAULT_ERROR_TOAST_MS,
  DEFAULT_INFO_TOAST_MS,
  ExecToastModeContext,
  safeToastText,
} from './toast.js';

export interface ErrorNoticeAction {
  label: string;
  onClick: () => unknown;
  failureMessage?: string;
}

export interface ErrorNoticeProps {
  title: string;
  description?: string;
  status?: 'error' | 'warning' | 'info';
  action?: ErrorNoticeAction;
  secondaryAction?: ErrorNoticeAction;
  onDismiss?: () => void;
  persistent?: boolean;
  className?: string;
}

/**
 * Controlled toast error projection.
 * Renders zero inline DOM (`null`) and projects the error into the Astryx Toast layer.
 */
export function ErrorNotice(props: ErrorNoticeProps): React.JSX.Element | null {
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
  // The projection must NOT remount when the target changes: callers pass inline closures, so a keyed
  // remount on every parent render churns the toast layer (a card is shown and dismissed within one
  // tick, which Astryx leaves stuck on screen). The generation only resets the per-target action state.
  return <ErrorNoticeToast generation={target.generation} {...props} />;
}

function ErrorNoticeToast({
  generation,
  title,
  description,
  status = 'error',
  action,
  secondaryAction,
  onDismiss,
  persistent,
}: ErrorNoticeProps & { generation: number }): React.JSX.Element | null {
  const mode = useContext(ExecToastModeContext);
  const instanceId = useId();
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<number | null>(null);
  const [autoHidden, setAutoHidden] = useState(false);
  const [seenGeneration, setSeenGeneration] = useState(generation);
  const activeFlight = useRef<symbol | null>(null);
  if (seenGeneration !== generation) {
    setSeenGeneration(generation);
    setActionError(null);
    setActiveAction(null);
    setAutoHidden(false);
  }
  // A new target fences the old flight: its completion can no longer touch this notice.
  useLayoutEffect(() => {
    activeFlight.current = null;
  }, [generation]);
  const focusOrigin = useRef<HTMLElement | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => () => {
    activeFlight.current = null;
  }, []);

  const runAction = async (next: ErrorNoticeAction, index: number): Promise<void> => {
    if (activeFlight.current !== null) return;
    const flight = Symbol('toast-notice-action');
    activeFlight.current = flight;
    setActiveAction(index);
    setActionError(null);
    try {
      await next.onClick();
    } catch {
      if (activeFlight.current === flight) {
        setActionError(safeToastText(next.failureMessage ?? "That didn't work. Try again."));
      }
    } finally {
      if (activeFlight.current === flight) {
        activeFlight.current = null;
        setActiveAction(null);
      }
    }
  };

  const handleManualDismiss = (): void => {
    onDismissRef.current?.();
    if (!onDismissRef.current) setAutoHidden(true);
    if (focusOrigin.current?.isConnected) focusOrigin.current.focus();
  };

  const handleAutoDismiss = (): void => {
    if (onDismissRef.current) onDismissRef.current();
    else setAutoHidden(true);
  };

  const effectiveTone = actionError ? 'error' : status;
  const toastType = effectiveTone === 'info' ? 'info' : 'error';
  const unrecoverable = persistent ?? (
    !onDismiss && (action?.label === 'Restart Exec' || action?.label === 'Quit Exec')
  );
  const showDismiss = Boolean(onDismiss);
  const cleanTitle = safeToastText(title);
  const cleanDesc = description ? safeToastText(description, '') : '';
  const actionLabels = `${action?.label ?? ''}|${secondaryAction?.label ?? ''}`;

  const actions: ExecToastCardAction[] = [];
  if (secondaryAction) {
    actions.push({
      label: secondaryAction.label,
      onClick: () => void runAction(secondaryAction, 1),
      busy: activeAction === 1,
      disabled: activeAction !== null,
      primary: false,
    });
  }
  if (action) {
    actions.push({
      label: action.label,
      onClick: () => void runAction(action, 0),
      busy: activeAction === 0,
      disabled: activeAction !== null,
      primary: true,
    });
  }

  const renderCard = (dismissFromViewport?: () => void): React.JSX.Element => (
    <ExecToastCard
      tone={effectiveTone}
      title={cleanTitle}
      description={cleanDesc}
      actionError={actionError}
      actions={actions}
      showDismiss={showDismiss}
      dismissAriaLabel={`Dismiss ${cleanTitle}`}
      onDismiss={() => {
        if (!onDismissRef.current) dismissFromViewport?.();
        handleManualDismiss();
      }}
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
    />
  );

  if (mode === 'disabled' || autoHidden) return null;
  if (mode === 'layered') {
    return (
      <LayeredToastProjection
        uniqueID={`error-notice:${instanceId}`}
        type={toastType}
        isAutoHide={!unrecoverable}
        autoHideDuration={toastType === 'info' ? DEFAULT_INFO_TOAST_MS : DEFAULT_ERROR_TOAST_MS}
        announceText={[cleanTitle, cleanDesc, actionError].filter(Boolean).join(' ')}
        revisionKey={`${cleanTitle}|${cleanDesc}|${actionError ?? ''}|${activeAction ?? 'idle'}|${showDismiss}|${actionLabels}`}
        renderCard={renderCard}
        onAutoHide={handleAutoDismiss}
        onManualHide={handleManualDismiss}
      />
    );
  }

  if (typeof document === 'undefined') return null;
  const standaloneMode = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  return createPortal(
    <div data-exec-standalone-toast="" className="pointer-events-auto fixed right-4 bottom-4 z-[500] max-w-[356px]">
      <Theme theme={neutralTheme} mode={standaloneMode}>
        <Toast
          type={toastType}
          body={[cleanTitle, cleanDesc, actionError].filter(Boolean).join(' ')}
          isAutoHide={!unrecoverable}
          autoHideDuration={toastType === 'info' ? DEFAULT_INFO_TOAST_MS : DEFAULT_ERROR_TOAST_MS}
          onDismiss={(reason) => {
            if (reason === 'auto') handleAutoDismiss();
            else handleManualDismiss();
          }}
          renderContent={() => renderCard()}
        />
      </Theme>
    </div>,
    document.body,
  );
}

function LayeredToastProjection({
  uniqueID,
  type,
  isAutoHide,
  autoHideDuration,
  announceText,
  revisionKey,
  renderCard,
  onAutoHide,
  onManualHide,
}: {
  uniqueID: string;
  type: 'error' | 'info';
  isAutoHide: boolean;
  autoHideDuration: number;
  announceText: string;
  revisionKey: string;
  renderCard: (dismiss: () => void) => React.JSX.Element;
  onAutoHide: () => void;
  onManualHide: () => void;
}): null {
  const showToast = useToast();
  const [reprojectNonce, setReprojectNonce] = useState(0);
  const renderRef = useRef(renderCard);
  renderRef.current = renderCard;
  const autoHideRef = useRef(onAutoHide);
  autoHideRef.current = onAutoHide;
  const manualHideRef = useRef(onManualHide);
  manualHideRef.current = onManualHide;
  const unmountingRef = useRef(false);
  const dismissRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const dismiss = showToast({
      uniqueID,
      type,
      body: announceText,
      isAutoHide,
      autoHideDuration,
      renderContent: ({ dismiss: close }) => renderRef.current(close),
      onHide: (reason) => {
        if (unmountingRef.current) return;
        if (reason === 'auto') autoHideRef.current();
        else if (!isAutoHide) setReprojectNonce((n) => n + 1);
        else manualHideRef.current();
      },
    });
    dismissRef.current = dismiss;
  }, [showToast, uniqueID, type, isAutoHide, autoHideDuration, announceText, revisionKey, reprojectNonce]);

  useEffect(() => () => {
    unmountingRef.current = true;
    const dismiss = dismissRef.current;
    dismissRef.current = null;
    // Astryx finishes a toast's exit on the row's grid-template-rows transitionend. A card dismissed
    // before its enter transition has started never fires it and stays on screen forever, so the
    // dismissal waits briefly for the row to open.
    if (dismiss) setTimeout(dismiss, 100);
  }, []);

  return null;
}
