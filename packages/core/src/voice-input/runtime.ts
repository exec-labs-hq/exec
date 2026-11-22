import type { RealtimeHost, RealtimeHostHandlers } from '../voice/realtimeHost.js';
import type { AudioSubstrate } from '../voice/realtime/audioSubstrate.js';

export interface VoiceInputRuntimeDeps {
  substrate: AudioSubstrate;
  muted?: boolean;
  /** Dictation keeps speaker output off; only interactive RealtimeHost callers enable it. */
  playAudio?: boolean;
}

/**
 * Narrow audio-to-transcription transport for voice task input.
 *
 * This runtime intentionally has no dependency on the retired coding kernel,
 * worker supervisor, tool registry, provider router, or task state. The
 * Console sends final user transcript text to the already-selected harness.
 */
export class VoiceInputRuntime {
  private currentHost: RealtimeHost | null = null;
  private started = false;
  private muted: boolean;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(private readonly deps: VoiceInputRuntimeDeps) {
    this.muted = deps.muted ?? false;
  }

  handlers(): RealtimeHostHandlers {
    if (!this.deps.playAudio) return {};
    return {
      onAudio: (pcm) => this.deps.substrate.play(pcm),
    };
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  /** Delivers one frame to the connected host, if any. */
  sendAudio(pcm: Buffer): void {
    if (this.muted) return;
    this.currentHost?.sendAudio(pcm);
  }

  setHost(host: RealtimeHost): void {
    this.currentHost = host;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribers.push(
      this.deps.substrate.onFrame((pcm) => this.sendAudio(pcm)),
      this.deps.substrate.onSpeechStart(() => {
        if (!this.muted) this.bargeIn();
      }),
    );
    if (this.deps.substrate.onSpeechEnd) {
      this.unsubscribers.push(
        this.deps.substrate.onSpeechEnd(() => {
          if (!this.muted) this.currentHost?.endAudioTurn?.();
        }),
      );
    }
  }

  stop(): void {
    this.started = false;
    this.currentHost = null;
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
  }

  bargeIn(): void {
    this.deps.substrate.flush();
    this.currentHost?.cancelResponse();
  }
}
