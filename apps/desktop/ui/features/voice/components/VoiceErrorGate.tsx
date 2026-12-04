import type { ErrorPayload, SessionState } from '../../../platform/tauri/event-contract.js';
import { GENERIC_FAILURE_MESSAGE } from '../../../platform/tauri/operations.js';
import { dictationAct } from '../../../platform/tauri/dictation.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { DICTATION_SETTINGS_SYNCING_MESSAGE, OPENROUTER_KEY_DEEPLINK, sanitizeVoiceError } from '../model/voice-error-copy.js';

const END_FAILED_COPY = "Couldn't end the call. Try again.";
const COPY_FAILED_COPY = "Exec couldn't copy that. Try again.";
const SCREEN_FAILED_COPY = "Exec couldn't share your screen. Try again.";
const DICTATION_KEY_COPY = 'Your API key was not accepted. Check it in Settings, then try again.';
const DICTATION_MIC_COPY = "Exec couldn't use your microphone. Check it in Settings, then try again.";

export interface VoiceErrorGateProps {
  sessionState: SessionState;
  error: ErrorPayload | null;
  voiceUnavailable: boolean;
  /** The live call could not be ended. Shown even though the call is still running. */
  endFailed?: boolean;
  onEnd?: () => void | Promise<void>;
  onRetryVoice: () => void | Promise<void>;
  onOpenSettings: () => void;
  /** Opens the OpenRouter key in Settings, for a dictation key the provider refused. */
  onOpenOpenRouterKey?: () => void;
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
  onOpenOpenRouterKey,
  onDismiss,
}: VoiceErrorGateProps): React.JSX.Element | null {
  if (!error || error.kind === 'voice_not_configured' || error.kind === 'dictation_not_configured') return null;
  if (error.kind === 'dictation_settings_syncing') {
    return (
      <ErrorNotice
        title="Dictation is getting ready"
        description={sanitizeVoiceError(error.message, DICTATION_SETTINGS_SYNCING_MESSAGE)}
        status="info"
        onDismiss={onDismiss}
      />
    );
  }
  if (error.kind === 'dictation_failed') {
    if (!error.fix_deeplink) return null;
    if (error.fix_deeplink === OPENROUTER_KEY_DEEPLINK) {
      return (
        <ErrorNotice
          persistent={error.transient === false}
          title="Check your OpenRouter key"
          description={sanitizeVoiceError(error.message, DICTATION_KEY_COPY)}
          onDismiss={onDismiss}
          action={onOpenOpenRouterKey ? { label: 'Open API keys', onClick: onOpenOpenRouterKey } : undefined}
        />
      );
    }
    return (
      <ErrorNotice
        persistent={error.transient === false}
        title="Dictation needs attention"
        description={sanitizeVoiceError(error.message, DICTATION_MIC_COPY)}
        onDismiss={onDismiss}
        action={{ label: 'Open Permissions', onClick: onOpenSettings }}
      />
    );
  }
  if (error.kind === 'dictation_copy_failed') {
    return (
      <ErrorNotice
        persistent={error.transient === false}
        title="Dictation needs attention"
        description={sanitizeVoiceError(error.message, COPY_FAILED_COPY)}
        onDismiss={onDismiss}
        action={{ label: 'Try again', onClick: () => dictationAct('copy'), failureMessage: COPY_FAILED_COPY }}
      />
    );
  }
  if (error.kind === 'screen_context_failed') {
    return (
      <ErrorNotice
        persistent={error.transient === false}
        title="Voice needs attention"
        description={sanitizeVoiceError(error.message, SCREEN_FAILED_COPY)}
        onDismiss={onDismiss}
        action={error.fix_deeplink ? { label: 'Open Permissions', onClick: onOpenSettings } : undefined}
      />
    );
  }
  const micPermission = error.kind === 'microphone_permission' && (sessionState === 'idle' || sessionState === 'error');
  const admissionFailed = error.kind === 'voice_admission_failed' && (sessionState === 'idle' || sessionState === 'error');
  const startFailed = error.kind === 'voice_start_failed' && (sessionState === 'idle' || sessionState === 'error');
  if (!endFailed && !micPermission && !admissionFailed && !startFailed && sessionState !== 'error') return null;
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
