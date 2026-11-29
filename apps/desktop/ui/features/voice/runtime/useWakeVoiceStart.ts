import { useCoreEvent } from '../../../components/hooks/index.js';
import { lockHandsfree } from '../../../platform/tauri/voice.js';
import { useOnboardingActive } from '../../onboarding/public.js';
import type { VoiceDestination } from '../model/destination.js';

interface WakeVoiceStartInput {
  /** A call is already up. Waking then would only move or restart it. */
  callLive: boolean;
  /** False while voice remains locked before sign-in or onboarding completion. */
  enabled?: boolean;
  /** The most recently used bot, or `null` when there is none. */
  latestBotId: string | null;
  currentDestination?: VoiceDestination;
  chooseDestination: (destination: VoiceDestination) => void;
}

/**
 * Saying "Hey Exec" starts a hands-free call with the latest bot. The call docks into the sidebar
 * when the Console is focused and floats as the pill otherwise, which `useVoiceDockMode` decides
 * from the live call, so this only has to start it.
 *
 * With no bot the call still starts and the voice says where requests can go: the same answer as a
 * call opened with the talk keys, not a second, separate message to keep in step.
 * A refused start (no microphone access) has already been reported by the native shell.
 */
export function useWakeVoiceStart({
  callLive,
  enabled = true,
  latestBotId,
  currentDestination,
  chooseDestination,
}: WakeVoiceStartInput): void {
  const onboarding = useOnboardingActive();
  useCoreEvent('voice:wake', () => {
    if (!enabled || onboarding || callLive) return;
    const previous = currentDestination;
    if (latestBotId !== null) chooseDestination({ kind: 'tasks', conversationId: latestBotId });
    void lockHandsfree().catch(() => {
      if (latestBotId !== null && previous !== undefined) chooseDestination(previous);
    });
  });
}
