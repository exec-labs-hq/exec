import { useLayoutEffect, useRef } from 'react';
import { AnimatedExecWordmark } from '../../../components/brand/AnimatedExecWordmark.js';
import { ExecRecovery } from './ExecRecovery.js';

export interface CoreRecoveryOverlayProps {
  state: 'recovering' | 'unavailable' | 'incompatible';
  message: string;
  onRestart: () => Promise<void>;
  onQuit: () => Promise<void>;
}

/** Keeps global core recovery above all Console content, including Settings and modal dialogs. */
export function CoreRecoveryOverlay({
  state,
  message,
  onRestart,
  onQuit,
}: CoreRecoveryOverlayProps): React.JSX.Element {
  const overlayRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = overlayRef.current;
    if (!el) return undefined;
    try {
      el.showPopover?.();
    } catch {
      // Popover API unavailable or already open.
    }
    return () => {
      try {
        el.hidePopover?.();
      } catch {
        // Already hidden or detached.
      }
    };
  }, []);

  return (
    <div
      ref={overlayRef}
      data-core-recovery-overlay="true"
      popover="manual"
      className="fixed inset-0 z-[100] m-0 flex h-full w-full max-h-none max-w-none items-center justify-center border-0 bg-background px-6"
    >
      <AnimatedExecWordmark />
      <ExecRecovery
        state={state}
        message={message}
        onRestart={onRestart}
        onQuit={onQuit}
      />
    </div>
  );
}
