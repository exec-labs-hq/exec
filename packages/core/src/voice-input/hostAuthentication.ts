/** Close microphone and live work before a new account can use this host. */
import type { Runtime, VoiceHostState } from './hostTypes.js';

export async function retireAuthentication(
  state: VoiceHostState,
  active: Runtime | null,
  publish: () => void,
): Promise<void> {
  state.voiceSessionGeneration += 1;
  state.pttHeld = false;
  state.handsfreeLocked = false;
  state.voiceMuted = true;
  state.captureWasOpen = false;
  state.voiceBinding = null;
  const dictation = state.voiceSession;
  const live = state.liveInput;
  state.voiceSession = null;
  state.liveInput = null;
  state.liveSpeaking = false;
  state.liveCallUp = false;
  active?.engine.config({ muted: true });
  active?.substrate.flush();
  live?.micClosed();
  publish();
  await Promise.all([dictation?.stop(), live?.stop()]);
}
