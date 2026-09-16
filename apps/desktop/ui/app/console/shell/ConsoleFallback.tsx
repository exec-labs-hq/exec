import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { RecoveryGlyph } from '../../../components/icons/index.js';
import { logPaneFault } from './pane-fault-log.js';

interface State {
  failed: boolean;
}

/** Last-resort application recovery boundary. */
export class ConsoleFallback extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    logPaneFault('console', error);
    try {
      console.error('[console-fault]', info.componentStack);
    } catch {
      // Diagnostics must never affect recovery.
    }
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        className="col-span-full fixed inset-0 z-[100] flex h-full w-full min-h-0 items-center justify-center bg-background p-6 text-center"
      >
        <div className="flex max-w-[22rem] flex-col items-center rounded-card border border-border bg-card px-5 py-4 shadow-panel">
          <span aria-hidden="true" className="mb-2 flex h-7 w-7 items-center justify-center text-muted-foreground">
            <Icon icon={RecoveryGlyph} size="sm" color="inherit" />
          </span>
          <p className="type-body font-medium text-foreground">Exec needs to reload this window</p>
          <p className="type-caption mt-1 text-muted-foreground">
            Your conversations, tasks, and files are saved. Nothing was lost.
          </p>
          <div className="mt-3">
            <Button label="Reload" size="sm" variant="primary" onClick={() => window.location.reload()} />
          </div>
        </div>
      </div>
    );
  }
}
