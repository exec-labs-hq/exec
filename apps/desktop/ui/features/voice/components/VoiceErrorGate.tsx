import type { ErrorPayload, SessionState } from '../../../platform/tauri/event-contract.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';

export interface VoiceErrorGateProps {
  sessionState: SessionState;
  error: ErrorPayload | null;
  voiceUnavailable: boolean;
  onRetryVoice: () => void | Promise<void>;
  onOpenSettings: () => void;
}

/** Presents the Voice-specific recovery action without obscuring the core gate. */
export function VoiceErrorGate({
  sessionState,
  error,
  voiceUnavailable,
  onRetryVoice,
  onOpenSettings,
}: VoiceErrorGateProps): React.JSX.Element | null {
  if (sessionState !== 'error' || !error) return null;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[104px] z-30 px-8">
      <div className="pointer-events-auto mx-auto w-full max-w-[720px]">
        <ErrorNotice
          title="Voice needs attention"
          description={errorMessage(error)}
          className="my-2 shadow-panel"
          action={voiceUnavailable ? { label: 'Try again', onClick: onRetryVoice,
            failureMessage: "Voice couldn't reconnect. You can continue using text and try again." } : undefined}
          secondaryAction={error.fix_deeplink ? { label: 'Open Settings', onClick: onOpenSettings } : undefined}
        />
      </div>
    </div>
  );
}
