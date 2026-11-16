import type { ErrorPayload, SessionState } from '../../../platform/tauri/event-contract.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';

const END_FAILED_COPY = "Couldn't end the call. Try again.";

export interface VoiceErrorGateProps {
  sessionState: SessionState;
  error: ErrorPayload | null;
  voiceUnavailable: boolean;
  /** The live call could not be ended. Shown even though the call is still running. */
  endFailed?: boolean;
  onEnd?: () => void | Promise<void>;
  onRetryVoice: () => void | Promise<void>;
  onOpenSettings: () => void;
}

/** Presents the Voice-specific recovery action without obscuring the core gate. */
export function VoiceErrorGate({
  sessionState,
  error,
  voiceUnavailable,
  endFailed = false,
  onEnd,
  onRetryVoice,
  onOpenSettings,
}: VoiceErrorGateProps): React.JSX.Element | null {
  const micPermission = error?.kind === 'microphone_permission' && (sessionState === 'idle' || sessionState === 'error');
  if (!error || (!endFailed && !micPermission && sessionState !== 'error')) return null;
  const retryEnd = endFailed && onEnd !== undefined;
  const description = retryEnd
    ? END_FAILED_COPY
    : micPermission
      ? (error.message || 'Microphone access is not granted. Open Permissions to allow it.')
      : errorMessage(error);

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[104px] z-30 px-8">
      <div className="pointer-events-auto mx-auto w-full max-w-[720px]">
        <ErrorNotice
          title="Voice needs attention"
          description={description}
          className="my-2 shadow-panel"
          action={retryEnd ? { label: 'Try again', onClick: onEnd,
            failureMessage: END_FAILED_COPY }
            : micPermission ? { label: 'Open Permissions', onClick: onOpenSettings }
            : voiceUnavailable ? { label: 'Try again', onClick: onRetryVoice,
              failureMessage: "Voice couldn't reconnect. You can continue using text and try again." } : undefined}
          secondaryAction={!micPermission && error.fix_deeplink ? { label: 'Open Settings', onClick: onOpenSettings } : undefined}
        />
      </div>
    </div>
  );
}
