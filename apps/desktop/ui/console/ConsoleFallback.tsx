/**
 * The last thing standing when a render fault reaches the root.
 *
 * A pane-level boundary handles a fault inside one pane. A fault raised by the
 * Console shell itself - a render loop, an invariant broken in shared layout
 * state - unwinds past every pane boundary, and without something here React
 * unmounts the tree and leaves an empty black window. An empty window tells a
 * person their work is gone, when in reality nothing durable was lost: every
 * conversation, task and file is already committed outside the renderer.
 *
 * So this says exactly that, and offers the one action that fixes it.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { RecoveryGlyph } from '../shared/icons.js';
import { logPaneFault } from '../shared/pane-fault-log.js';

interface State {
  failed: boolean;
}

export class ConsoleFallback extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    logPaneFault('console', error);
    try {
      // The component stack is the only thing that makes a render loop
      // diagnosable after the fact, and it names components, never content.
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
          <span
            aria-hidden="true"
            className="mb-2 flex h-7 w-7 items-center justify-center text-muted-foreground"
          >
            <Icon icon={RecoveryGlyph} size="sm" color="inherit" />
          </span>
          <p className="type-body font-medium text-foreground">Exec needs to reload this window</p>
          <p className="type-caption mt-1 text-muted-foreground">
            Your conversations, tasks, and files are saved. Nothing was lost.
          </p>
          <div className="mt-3">
            <Button
              label="Reload"
              size="sm"
              variant="primary"
              onClick={() => window.location.reload()}
            />
          </div>
        </div>
      </div>
    );
  }
}
