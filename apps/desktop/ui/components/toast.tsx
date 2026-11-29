import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  useToast,
  type ShowToastFn,
  type ToastContentRenderFn,
  type ToastDismissFn,
  type ToastOptions,
} from '@astryxdesign/core/Toast';
import { ExecToastCard, type ExecToastCardAction } from './ExecToastCard.js';
import { metrics } from '../platform/metrics/index.js';
import {
  observeToastTopLayer,
  promoteToastViewports,
  promoteToastViewportsAfterDispatch,
} from './toast-top-layer.js';

export { promoteToastViewports };

export const DEFAULT_ERROR_TOAST_MS = 6_000;
export const DEFAULT_INFO_TOAST_MS = 4_500;
const FALLBACK_ERROR_COPY = "Couldn't complete that action. Try again.";
const ACTION_FAILURE_COPY = "That didn't work. Try again.";
const MAX_TOAST_CHARS = 220;

const NOOP_DISMISS: ToastDismissFn = () => undefined;

export type ExecToastMode = 'layered' | 'disabled' | 'standalone';
export const ExecToastModeContext = createContext<ExecToastMode>('standalone');

let activeWindowToast: ShowToastFn | null = null;
let disabledWindowCount = 0;

export interface ToastActionOption {
  label: string;
  onClick: () => unknown;
  failureMessage?: string;
}

export interface ErrorToastOptions {
  description?: string;
  uniqueID?: string;
  action?: ToastActionOption;
  secondaryAction?: ToastActionOption;
  onDismiss?: () => void;
  isAutoHide?: boolean;
  renderContent?: ToastContentRenderFn;
}

type ToastObserver = (event: { type: 'error' | 'info'; body: string; description?: string; uniqueID: string }) => void;
const testObservers = new Set<ToastObserver>();

/** Sanitizes toast copy so control chars, raw object coercions, or em-dashes never reach the UI. */
export function safeToastText(message: string, fallback = FALLBACK_ERROR_COPY): string {
  const cleaned = message
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\u2014/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned === '[object Object]') return fallback;
  const points = [...cleaned];
  return points.length <= MAX_TOAST_CHARS ? cleaned : `${points.slice(0, MAX_TOAST_CHARS - 1).join('').trimEnd()}…`;
}

function notifyObservers(type: 'error' | 'info', body: string, uniqueID: string, description?: string): void {
  for (const observer of testObservers) observer({ type, body, description, uniqueID });
}

function isElementNode(node: EventTarget): node is Element {
  return 'nodeType' in node && node.nodeType === 1;
}

/** True when an event originated inside an Exec Toast or the Notifications top-layer region. */
export function isToastInteraction(event: Event): boolean {
  return event.composedPath().some((node) => isElementNode(node) && (
    node.hasAttribute('data-exec-toast')
    || node.hasAttribute('data-exec-standalone-toast')
    || (node.getAttribute('role') === 'region' && node.getAttribute('aria-label') === 'Notifications')
  ));
}

/** Subscribe to imperative toast dispatches in unit tests without mounting the full theme tree. */
export function onToastDispatchedForTest(observer: ToastObserver): () => void {
  testObservers.add(observer);
  return () => { testObservers.delete(observer); };
}

function ImperativeToastContent({
  title,
  description,
  action,
  secondaryAction,
  dismiss,
}: {
  title: string;
  description?: string;
  action?: ToastActionOption;
  secondaryAction?: ToastActionOption;
  dismiss: () => void;
}): React.JSX.Element {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const flightRef = useRef(false);

  const invoke = (target: ToastActionOption, index: number): void => {
    if (flightRef.current) return;
    flightRef.current = true;
    setActiveIndex(index);
    void Promise.resolve()
      .then(() => target.onClick())
      .then(() => dismiss())
      .catch(() => showErrorToast(target.failureMessage ?? ACTION_FAILURE_COPY))
      .finally(() => {
        flightRef.current = false;
        setActiveIndex(null);
      });
  };

  const actions: ExecToastCardAction[] = [];
  if (secondaryAction) {
    actions.push({ label: secondaryAction.label, onClick: () => invoke(secondaryAction, 1), busy: activeIndex === 1, disabled: activeIndex !== null, primary: false });
  }
  if (action) {
    actions.push({ label: action.label, onClick: () => invoke(action, 0), busy: activeIndex === 0, disabled: activeIndex !== null, primary: true });
  }

  return (
    <ExecToastCard tone="error" title={title} description={description} actions={actions} showDismiss onDismiss={dismiss} />
  );
}

function toToastOptions(message: string, uniqueIDOrOptions?: string | ErrorToastOptions): {
  title: string;
  description?: string;
  id: string;
  options: ToastOptions;
} {
  const opts = typeof uniqueIDOrOptions === 'string'
    ? { uniqueID: uniqueIDOrOptions }
    : (uniqueIDOrOptions ?? {});
  const title = safeToastText(message, FALLBACK_ERROR_COPY);
  const description = opts.description ? safeToastText(opts.description, '') : undefined;
  const id = opts.uniqueID ?? `exec-error:${title}${description ? `:${description}` : ''}`;

  return {
    title,
    description,
    id,
    options: {
      body: [title, description].filter(Boolean).join(' '),
      type: 'error',
      isAutoHide: opts.isAutoHide ?? true,
      autoHideDuration: DEFAULT_ERROR_TOAST_MS,
      uniqueID: id,
      renderContent: opts.renderContent ?? (({ dismiss }) => (
        <ImperativeToastContent
          title={title}
          description={description}
          action={opts.action}
          secondaryAction={opts.secondaryAction}
          dismiss={dismiss}
        />
      )),
      onHide: opts.onDismiss ? () => opts.onDismiss?.() : undefined,
    },
  };
}

/** Binds the window-level Astryx ToastViewport to imperative callers in runtime/platform modules. */
export function ExecToastBridge({ enabled = true }: { enabled?: boolean }): React.JSX.Element {
  if (enabled) return <EnabledExecToastBridge />;
  return <DisabledExecToastBridge />;
}

function EnabledExecToastBridge(): null {
  const showToast = useToast();
  useEffect(() => {
    const bridgedToast: ShowToastFn = (options) => {
      const dismiss = showToast(options);
      promoteToastViewportsAfterDispatch();
      return dismiss;
    };
    activeWindowToast = bridgedToast;
    const disconnect = observeToastTopLayer();
    return () => {
      disconnect();
      if (activeWindowToast === bridgedToast) activeWindowToast = null;
    };
  }, [showToast]);
  return null;
}

function DisabledExecToastBridge(): null {
  useEffect(() => {
    disabledWindowCount += 1;
    return () => { disabledWindowCount = Math.max(0, disabledWindowCount - 1); };
  }, []);
  return null;
}

/** Imperative error toast safe to call from async handlers, IPC callbacks, and non-React owners. */
export function showErrorToast(
  message: string,
  uniqueIDOrOptions?: string | ErrorToastOptions,
): ToastDismissFn {
  const { title, description, id, options } = toToastOptions(message, uniqueIDOrOptions);
  notifyObservers('error', title, id, description);
  metrics.inc('exec_ui_error_toasts_total', {});
  if (disabledWindowCount > 0 || !activeWindowToast) return NOOP_DISMISS;
  return activeWindowToast(options);
}

/** Imperative info toast safe to call from async handlers and non-React owners. */
export function showInfoToast(message: string, uniqueID?: string): ToastDismissFn {
  const body = safeToastText(message, '');
  if (!body) return NOOP_DISMISS;
  const id = uniqueID ?? `exec-info:${body}`;
  notifyObservers('info', body, id);
  if (disabledWindowCount > 0 || !activeWindowToast) return NOOP_DISMISS;
  return activeWindowToast({
    body,
    type: 'info',
    isAutoHide: true,
    autoHideDuration: DEFAULT_INFO_TOAST_MS,
    uniqueID: id,
    renderContent: ({ dismiss }) => (
      <ExecToastCard tone="info" title={body} showDismiss onDismiss={dismiss} />
    ),
  });
}

export interface ExecToast {
  error: (message: string, uniqueIDOrOptions?: string | ErrorToastOptions) => ToastDismissFn;
  info: (message: string, uniqueID?: string) => ToastDismissFn;
  raw: ShowToastFn;
  mode: ExecToastMode;
}

/** Component hook returning deduplicated, auto-hiding error and info toast helpers. */
export function useExecToast(): ExecToast {
  const mode = useContext(ExecToastModeContext);
  const layeredToast = useToast();
  const raw: ShowToastFn = useCallback((options: ToastOptions): ToastDismissFn => {
    if (mode === 'disabled') return NOOP_DISMISS;
    if (mode === 'layered') {
      const dismiss = layeredToast(options);
      promoteToastViewportsAfterDispatch();
      return dismiss;
    }
    return activeWindowToast ? activeWindowToast(options) : NOOP_DISMISS;
  }, [layeredToast, mode]);

  const error = useCallback((
    message: string,
    uniqueIDOrOptions?: string | ErrorToastOptions,
  ): ToastDismissFn => {
    const { title, description, id, options } = toToastOptions(message, uniqueIDOrOptions);
    notifyObservers('error', title, id, description);
    metrics.inc('exec_ui_error_toasts_total', {});
    return raw(options);
  }, [raw]);

  const info = useCallback((message: string, uniqueID?: string): ToastDismissFn => {
    const body = safeToastText(message, '');
    if (!body) return NOOP_DISMISS;
    const id = uniqueID ?? `exec-info:${body}`;
    notifyObservers('info', body, id);
    return raw({
      body,
      type: 'info',
      isAutoHide: true,
      autoHideDuration: DEFAULT_INFO_TOAST_MS,
      uniqueID: id,
      renderContent: ({ dismiss }) => (
        <ExecToastCard tone="info" title={body} showDismiss onDismiss={dismiss} />
      ),
    });
  }, [raw]);

  return useMemo(() => ({ error, info, raw, mode }), [error, info, raw, mode]);
}
