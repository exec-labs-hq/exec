import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { SettingsGlyph, XGlyph } from '../../../components/icons/index.js';
import { VoiceStatusMark } from './VoiceStatusMark.js';

const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';

export interface VoiceUnconfiguredRailDockProps {
  onOpenSettings: () => void;
  onDismiss?: () => void;
}

/**
 * Compact 52px rail totem shown in the collapsed sidebar when Voice is triggered before a Gemini
 * key is configured in Open-Source Mode. Mirrors DictationDock's collapsed rail layout.
 */
export function VoiceUnconfiguredRailDock({
  onOpenSettings,
  onDismiss,
}: VoiceUnconfiguredRailDockProps): React.JSX.Element {
  return (
    <div
      role="group"
      aria-label="Voice not configured"
      data-testid="voice-unconfigured-rail-dock"
      className="flex w-full select-none flex-col items-center gap-2 px-2"
    >
      <Tooltip content="Voice not configured - Add your Gemini key in Settings" placement="end" hasHoverIndication={false}>
        <span><VoiceStatusMark bars="resting" size="sm" /></span>
      </Tooltip>
      <span className="sr-only" role="status">Voice not configured. Add your Gemini key in Settings.</span>
      <Tooltip content="Open Settings" placement="end" hasHoverIndication={false}>
        <button
          type="button"
          aria-label="Open Settings"
          onClick={onOpenSettings}
          className={`flex size-8 shrink-0 items-center justify-center rounded-pill bg-primary text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 motion-reduce:transition-none ${focusRing}`}
        >
          <Icon icon={SettingsGlyph} size="sm" color="inherit" />
        </button>
      </Tooltip>
      {onDismiss && (
        <Tooltip content="Dismiss" placement="end" hasHoverIndication={false}>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={onDismiss}
            className={`flex size-8 shrink-0 items-center justify-center rounded-pill bg-muted text-foreground transition-colors duration-(--duration-fast) hover:bg-border-strong motion-reduce:transition-none ${focusRing}`}
          >
            <Icon icon={XGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}
