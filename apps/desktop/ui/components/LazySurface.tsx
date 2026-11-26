import {
  Component,
  createElement,
  createRef,
  Fragment,
  lazy,
  Suspense,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { createLogger } from '../platform/logging/index.js';
import { LoadingIndicator } from './LoadingIndicator.js';
import { RecoveryGlyph } from './icons/index.js';
import { showErrorToast } from './toast.js';
let lazyRetryEpoch = 0;

/** Advances the retry epoch so rejected `lazyWithRetry` wrappers re-import on recovery. */
export function bumpLazyRetryEpoch(): void {
  lazyRetryEpoch += 1;
}

/**
 * Wraps `React.lazy` so a rejected chunk import surfaces deterministically to
 * `<LazySurfaceBoundary>` during the current epoch, then re-imports cleanly once
 * the boundary retries, resets on `resetKeys`, or unmounts from an error state.
 */
export function lazyWithRetry<P extends object>(
  factory: () => Promise<{ default: ComponentType<P> }>,
): ComponentType<P> {
  let inner: LazyExoticComponent<ComponentType<P>> | null = null;
  let failedAtEpoch: number | null = null;
  const getInner = (): LazyExoticComponent<ComponentType<P>> => {
    if (failedAtEpoch !== null && failedAtEpoch !== lazyRetryEpoch) {
      inner = null;
      failedAtEpoch = null;
    }
    if (inner === null) {
      const startedEpoch = lazyRetryEpoch;
      inner = lazy(() =>
        factory().catch((error: unknown) => {
          failedAtEpoch = startedEpoch;
          throw error;
        }),
      );
    }
    return inner;
  };
  function RetryableLazySurface(props: P): ReactNode {
    const Current = getInner();
    return createElement(Current, props);
  }
  RetryableLazySurface.displayName = 'LazyWithRetry';
  return RetryableLazySurface;
}

export function PaneLoadingFallback({ label, visuallyHidden = false }: {
  label: string;
  visuallyHidden?: boolean;
}): React.JSX.Element {
  return (
    <div className="flex h-full min-h-0 w-full items-center justify-center bg-background text-muted-foreground">
      <LoadingIndicator size="sm" label={label} visuallyHidden={visuallyHidden} />
    </div>
  );
}

interface BoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
  resetKeys?: readonly unknown[];
  inline?: boolean;
  title?: string;
}

interface BoundaryState {
  error: Error | null;
  nonce: number;
}

function keysChanged(a: readonly unknown[] = [], b: readonly unknown[] = []): boolean {
  if (a.length !== b.length) return true;
  return a.some((item, index) => !Object.is(item, b[index]));
}

/**
 * Geometry-stable error + Suspense boundary for lazily loaded UI surfaces.
 * Preserves surrounding route, tab, and dirty-draft owners when a chunk fails.
 */
export class LazySurfaceBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null, nonce: 0 };
  private readonly fallbackRef = createRef<HTMLDivElement>();

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error): void {
    createLogger('lazy-surface').error('lazy surface crashed', { error });
    showErrorToast(this.props.title ?? 'This panel ran into a problem. Try again.', 'lazy-surface');
  }

  componentDidMount(): void {
    if (this.state.error && !this.props.inline) this.fallbackRef.current?.focus();
  }

  componentDidUpdate(previous: BoundaryProps, previousState: BoundaryState): void {
    if (this.state.error && keysChanged(previous.resetKeys, this.props.resetKeys)) {
      bumpLazyRetryEpoch();
      this.setState({ error: null });
      return;
    }
    if (!previousState.error && this.state.error && !this.props.inline) {
      this.fallbackRef.current?.focus();
    }
  }

  componentWillUnmount(): void {
    if (this.state.error) bumpLazyRetryEpoch();
  }

  private readonly retry = (): void => {
    bumpLazyRetryEpoch();
    this.setState((state) => ({ error: null, nonce: state.nonce + 1 }));
  };

  render(): ReactNode {
    if (!this.state.error) {
      return (
        <Suspense fallback={this.props.fallback}>
          <Fragment key={this.state.nonce}>{this.props.children}</Fragment>
        </Suspense>
      );
    }

    if (this.props.inline) {
      return (
        <span
          role="region"
          aria-label={this.props.title ?? 'Unavailable preview'}
          className="inline-flex items-center gap-2 rounded-sm border border-border bg-muted/40 px-2 py-1 type-caption text-muted-foreground"
        >
          <span>{this.props.title ?? "Couldn't load preview"}</span>
          <Button label="Try again" size="sm" variant="secondary" onClick={this.retry} />
        </span>
      );
    }

    return (
      <div
        ref={this.fallbackRef}
        tabIndex={-1}
        role="region"
        aria-label={this.props.title ?? 'Unavailable panel'}
        className="flex h-full min-h-0 w-full items-center justify-center bg-background p-4 text-center outline-none"
      >
        <div className="flex max-w-xs flex-col items-center rounded-card border border-border bg-card px-4 py-3 shadow-panel">
          <span
            className="mb-2 flex h-7 w-7 items-center justify-center text-muted-foreground"
            aria-hidden={true}
          >
            <Icon icon={RecoveryGlyph} size="sm" color="inherit" />
          </span>
          <p className="type-body font-medium text-foreground">
            {this.props.title ?? 'This panel ran into a problem'}
          </p>
          <p className="type-caption mt-1 mb-2 text-muted-foreground">
            Your work and other panels are safe.
          </p>
          <Button label="Try again" size="sm" variant="secondary" onClick={this.retry} />
        </div>
      </div>
    );
  }
}
