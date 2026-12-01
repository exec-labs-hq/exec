import { NoticeHold } from './NoticeHold.js';
import { VoiceCallPill } from './VoiceCallPill.js';
import { VoiceUnconfiguredRailDock } from './VoiceUnconfiguredRailDock.js';

/**
 * The "voice needs a Gemini key" notice in the Console sidebar: a rail totem when the sidebar is
 * collapsed, the idle pill otherwise. It holds its timeout while read, and Escape dismisses it.
 */
export function VoiceUnconfiguredDock({
  sidebarOpen,
  destinationLabel,
  message,
  onOpenSettings,
  onDismiss,
  onHeldChange,
  onMuteChange,
}: {
  sidebarOpen: boolean;
  destinationLabel: string;
  message: string;
  onOpenSettings: () => void;
  onDismiss: () => void;
  onHeldChange: (held: boolean) => void;
  onMuteChange: (muted: boolean) => void;
}): React.JSX.Element {
  return (
    <NoticeHold active onHeldChange={onHeldChange} onEscape={onDismiss}>
      {sidebarOpen ? (
        <VoiceCallPill
          state="idle"
          muted={false}
          destinationLabel={destinationLabel}
          callError={message}
          errorKind="voice_not_configured"
          onRetryVoice={onOpenSettings}
          onDismissError={onDismiss}
          onMuteChange={onMuteChange}
          onEnd={onDismiss}
        />
      ) : (
        <VoiceUnconfiguredRailDock onOpenSettings={onOpenSettings} onDismiss={onDismiss} />
      )}
    </NoticeHold>
  );
}
