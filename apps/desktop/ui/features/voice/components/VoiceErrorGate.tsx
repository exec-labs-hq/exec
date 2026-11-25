import type { ErrorPayload, SessionState } from '../../../platform/tauri/event-contract.js';
import { GENERIC_FAILURE_MESSAGE } from '../../../platform/tauri/operations.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { sanitizeVoiceError } from '../model/voice-error-copy.js';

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
  onDismiss?: () => void;
}

/** Projects Voice-specific recovery errors into the window Toast layer without inline banners. */
export function VoiceErrorGate({
  sessionState,
  error,
  voiceUnavailable,
  endFailed = false,
  onEnd,
  onRetryVoice,
  onOpenSettings,
  onDismiss,
}: VoiceErrorGateProps): React.JSX.Element | null {
  const micPermission = error?.kind === 'microphone_permission' && (sessionState === 'idle' || sessionState === 'error');
  const admissionFailed = error?.kind === 'voice_admission_failed' && (sessionState === 'idle' || sessionState === 'error');
  const startFailed = error?.kind === 'voice_start_failed' && (sessionState === 'idle' || sessionState === 'error');
  if (!error || (!endFailed && !micPermission && !admissionFailed && !startFailed && sessionState !== 'error')) return null;
  const retryEnd = endFailed && onEnd !== undefined;
  const description = retryEnd
    ? END_FAILED_COPY
    : micPermission
      ? sanitizeVoiceError(error.message, 'Microphone access is not granted. Open Permissions to allow it.')
      : sanitizeVoiceError(error.message, GENERIC_FAILURE_MESSAGE);
  const canRetryVoice = !retryEnd && !micPermission && !startFailed && (voiceUnavailable || admissionFailed || error.kind !== 'voice_input_boot');

  return (
    <ErrorNotice
      persistent={micPermission || error.transient === false}
      title="Voice needs attention"
      description={description}
      onDismiss={onDismiss}
      action={retryEnd
        ? { label: 'Try again', onClick: onEnd, failureMessage: END_FAILED_COPY }
        : micPermission
          ? { label: 'Open Permissions', onClick: onOpenSettings }
          : canRetryVoice
            ? {
              label: 'Try again',
              onClick: onRetryVoice,
              failureMessage: "Voice couldn't reconnect. You can continue using text and try again.",
            }
            : undefined}
      secondaryAction={!micPermission && error.fix_deeplink ? { label: 'Open Settings', onClick: onOpenSettings } : undefined}
    />
  );
}
