import { ExecRecovery } from './ExecRecovery.js';

export interface CoreRecoveryOverlayProps {
  state: 'recovering' | 'unavailable' | 'incompatible';
  message: string;
  onRetry: () => Promise<void>;
  onRestart: () => Promise<void>;
  onQuit: () => Promise<void>;
}

/** Keeps global core recovery above all Console content, including Settings. */
export function CoreRecoveryOverlay({
  state,
  message,
  onRetry,
  onRestart,
  onQuit,
}: CoreRecoveryOverlayProps): React.JSX.Element {
  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-background/90 px-6" role="alert">
      <ExecRecovery
        state={state}
        message={message}
        onRetry={onRetry}
        onRestart={onRestart}
        onQuit={onQuit}
      />
    </div>
  );
}
