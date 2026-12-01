import { Icon } from '@astryxdesign/core/Icon';

import { XGlyph } from '../../../components/icons/index.js';
import { dictationAct } from '../../../platform/tauri/dictation.js';
import { DICTATION_SPOKEN } from '../model/dictation-copy.js';
import { useNoticeHold } from '../runtime/useNoticeHold.js';
import { VoiceStatusMark } from './VoiceStatusMark.js';

const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';

export interface DictationNotConfiguredPillProps {
  dragging?: boolean;
}

/**
 * Floating corner card shown when Left Control is pressed before a Gemini key is configured in OSS mode.
 * Matches VoiceCallPill geometry so the native FULL companion window frames it cleanly.
 */
export function DictationNotConfiguredPill({
  dragging = false,
}: DictationNotConfiguredPillProps): React.JSX.Element {
  // The shell times this notice out; it waits while the pointer or focus is on it, and Escape dismisses.
  const hold = useNoticeHold(
    true,
    (held) => void dictationAct(held ? 'hold' : 'release').catch(() => undefined),
    () => void dictationAct('dismiss').catch(() => undefined),
  );
  return (
    <div
      {...hold}
      role="group"
      aria-label="Dictation not configured. Add your Gemini key in Settings."
      data-testid="dictation-not-configured-pill"
      data-dragging={dragging}
      data-tauri-drag-region
      className="voice-call-pill relative flex h-26 w-full select-none flex-col gap-2.5 rounded-dock border border-border-strong bg-floating-panel p-2 shadow-floating"
    >
      <div className="pointer-events-none flex min-h-0 flex-1 items-center gap-2.5 rounded-card bg-muted px-2.5">
        <VoiceStatusMark bars="resting" size="sm" />
        <div className="flex min-w-0 flex-1 flex-col justify-center overflow-hidden">
          <span className="truncate type-caption font-medium text-foreground">
            Dictation not configured
          </span>
          <span className="truncate type-micro text-muted-foreground">
            Add your Gemini key in Settings
          </span>
        </div>
      </div>
      <div className="flex h-8 min-w-0 shrink-0 items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => void dictationAct('open_settings').catch(() => undefined)}
          className={`flex h-8 shrink-0 items-center justify-center rounded-pill bg-primary px-3.5 type-button text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 motion-reduce:transition-none ${focusRing}`}
        >
          Open Settings
        </button>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => void dictationAct('dismiss').catch(() => undefined)}
          className={`flex size-8 shrink-0 items-center justify-center rounded-pill bg-muted text-foreground transition-colors duration-(--duration-fast) hover:bg-border-strong motion-reduce:transition-none ${focusRing}`}
        >
          <Icon icon={XGlyph} size="sm" color="inherit" />
        </button>
      </div>
      <span className="sr-only" role="status">{DICTATION_SPOKEN.not_configured}</span>
    </div>
  );
}
