import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { AnimatedExecWordmark } from '../../../features/home/components/AnimatedExecWordmark.js';
import { quitExec, restartExec } from '../../../platform/tauri/app.js';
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
      console.error('[console-fault]', error, info.componentStack);
    } catch {
      // Diagnostics must never affect recovery.
    }
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        className="col-span-full fixed inset-0 z-[100] flex h-full w-full min-h-0 items-center justify-center bg-background p-6 text-center"
      >
        <AnimatedExecWordmark className="scale-150" />
        <ErrorNotice
          persistent
          title="Exec needs to restart."
          description="The window ran into a problem. Restart Exec to continue."
          action={{ label: 'Restart Exec', onClick: restartExec,
            failureMessage: "Exec couldn't restart. Try again, or quit Exec and reopen it." }}
          secondaryAction={{ label: 'Quit Exec', onClick: quitExec,
            failureMessage: "Exec couldn't quit. Try again." }}
        />
      </div>
    );
  }
}
