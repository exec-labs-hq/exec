import { AnimatedExecWordmark } from '../../../features/home/components/AnimatedExecWordmark.js';
import { ExecRecovery } from './ExecRecovery.js';

export interface CoreRecoveryOverlayProps {
  state: 'recovering' | 'unavailable' | 'incompatible';
  message: string;
  onRestart: () => Promise<void>;
  onQuit: () => Promise<void>;
}

/** Keeps global core recovery above all Console content, including Settings. */
export function CoreRecoveryOverlay({
  state,
  message,
  onRestart,
  onQuit,
}: CoreRecoveryOverlayProps): React.JSX.Element {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background px-6">
      <AnimatedExecWordmark className="scale-150" />
      <ExecRecovery
        state={state}
        message={message}
        onRestart={onRestart}
        onQuit={onQuit}
      />
    </div>
  );
}
