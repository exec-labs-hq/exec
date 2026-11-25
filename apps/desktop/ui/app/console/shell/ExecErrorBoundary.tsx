import { Component, createElement, createRef, Fragment, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { logPaneFault } from './pane-fault-log.js';
import { RecoveryGlyph } from '../../../components/icons/index.js';
import { bumpLazyRetryEpoch } from '../../../components/LazySurface.js';
import { showErrorToast } from '../../../components/toast.js';

interface Props {
  children: ReactNode;
  resetKeys: readonly unknown[];
  scope: 'center' | 'right';
}

interface State { error: Error | null; nonce: number; }

/** Isolates a failed workspace panel without dropping the rest of the shell. */
export class ExecErrorBoundary extends Component<Props, State> {
  state: State = { error: null, nonce: 0 };
  private readonly fallbackRef = createRef<HTMLDivElement>();

  static getDerivedStateFromError(error: Error): Partial<State> { return { error }; }

  componentDidCatch(error: Error): void {
    logPaneFault(this.props.scope, error);
    showErrorToast('This panel ran into a problem. Try again.', `pane-fault:${this.props.scope}`);
  }

  componentDidMount(): void {
    if (this.state.error) this.fallbackRef.current?.focus();
  }

  componentDidUpdate(previous: Props, previousState: State): void {
    const keysChanged =
      previous.resetKeys.length !== this.props.resetKeys.length ||
      previous.resetKeys.some((key, index) => !Object.is(key, this.props.resetKeys[index]));
    if (this.state.error && keysChanged) {
      bumpLazyRetryEpoch();
      this.setState({ error: null });
      return;
    }
    if (!previousState.error && this.state.error) this.fallbackRef.current?.focus();
  }

  componentWillUnmount(): void {
    if (this.state.error) bumpLazyRetryEpoch();
  }

  render(): ReactNode {
    if (!this.state.error) return createElement(Fragment, { key: this.state.nonce }, this.props.children);
    return createElement(
      'div',
      { ref: this.fallbackRef, tabIndex: -1, role: 'region', 'aria-label': 'Panel recovery', className: 'flex h-full min-h-0 items-center justify-center p-4 text-center outline-none' },
      createElement(
        'div',
        { className: 'flex max-w-xs flex-col items-center rounded-card border border-border bg-card px-4 py-3 shadow-panel' },
        createElement('span', { className: 'mb-2 flex h-7 w-7 items-center justify-center text-muted-foreground', 'aria-hidden': true }, createElement(Icon, { icon: RecoveryGlyph, size: 'sm', color: 'inherit' })),
        createElement('p', { className: 'type-body font-medium text-foreground' }, 'This panel ran into a problem'),
        createElement('p', { className: 'type-caption mt-1 text-muted-foreground' }, 'Your work and other panels are safe.'),
        createElement(Button, { label: 'Reload panel', size: 'sm', variant: 'secondary', onClick: () => { bumpLazyRetryEpoch(); this.setState((state) => ({ error: null, nonce: state.nonce + 1 })); } }),
      ),
    );
  }
}
