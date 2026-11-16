import { useEffect, useRef, useState } from 'react';
import { companionDrag, type CompanionCorner } from '../../../platform/tauri/companion.js';
import { VoiceLauncherFace } from './VoiceLauncherFace.js';
import { VoicePillOpenButton } from './VoicePillOpenButton.js';

/** Idle means the microphone is closed. Only an explicit click asks the Console to start a call. */
export function VoiceLauncherPill({ onStart, corner = 'bottom-right', dragging = false, resetSignal = 0 }: {
  onStart: () => Promise<unknown>;
  corner?: CompanionCorner;
  dragging?: boolean;
  resetSignal?: number;
}): React.JSX.Element {
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastReset = useRef(resetSignal);
  useEffect(() => () => { clearTimeout(timer.current); pending.current = false; }, []);
  useEffect(() => {
    if (lastReset.current === resetSignal) return;
    lastReset.current = resetSignal;
    if (!pending.current) return;
    clearTimeout(timer.current);
    pending.current = false;
    setStarting(false);
    setFailed(true);
  }, [resetSignal]);
  const start = (): void => {
    if (pending.current) return;
    pending.current = true;
    setStarting(true);
    setFailed(false);
    // A state event normally replaces this component. A failed or lost admission stays retryable.
    timer.current = setTimeout(() => {
      pending.current = false;
      setStarting(false);
      setFailed(true);
    }, 8_000);
    void onStart().catch(() => {
      if (!pending.current) return;
      clearTimeout(timer.current);
      pending.current = false;
      setStarting(false);
      setFailed(true);
    });
  };

  return (
    <>
      <div className="voice-launcher absolute h-8 w-10 overflow-hidden p-1" data-corner={corner} data-dragging={dragging}>
        <VoicePillOpenButton
          label={starting ? 'Starting voice' : 'Start voice'}
          title={failed ? "Couldn't start voice. Click to retry." : 'Start voice - drag to another corner'}
          disabled={starting}
          onOpen={start}
          onDrag={companionDrag}
          dragging={dragging}
          outlineClassName="focus-visible:outline-launcher-foreground"
        />
        <VoiceLauncherFace />
      </div>
      <span className="sr-only" role="status">{starting ? 'Starting voice' : failed ? "Couldn't start voice. Try again." : 'Voice is off'}</span>
      {dragging ? <span className="sr-only" role="status">Dragging voice widget. Release to place it in a screen corner.</span> : null}
    </>
  );
}
