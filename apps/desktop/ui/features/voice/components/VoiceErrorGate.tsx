import type { ErrorPayload, SessionState } from '../../../platform/tauri/event-contract.js';
import { errorMessage } from '../../../platform/tauri/operations.js';

export interface VoiceErrorGateProps {
  sessionState: SessionState;
  error: ErrorPayload | null;
  voiceUnavailable: boolean;
  onRetryVoice: () => void;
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
        <div
          className="error-banner my-2 flex items-center gap-2.5 rounded-card border border-danger/45 bg-card px-2.5 py-2"
          role="alert"
        >
          <span className="type-caption flex-1 text-danger">{errorMessage(error)}</span>
          {voiceUnavailable && (
            <button type="button" className="interactive-surface type-button" onClick={onRetryVoice}>
              Try again
            </button>
          )}
          {error.fix_deeplink && (
            <button type="button" className="interactive-surface type-button" onClick={onOpenSettings}>
              Open Settings
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
