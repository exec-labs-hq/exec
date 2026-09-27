import type { RealtimeHost, RealtimeHostHandlers } from '../voice/realtimeHost.js';
import type { AudioSubstrate } from '../voice/realtime/audioSubstrate.js';

export interface VoiceInputRuntimeDeps {
  substrate: AudioSubstrate;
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
  private readonly unsubscribers: Array<() => void> = [];

  constructor(private readonly deps: VoiceInputRuntimeDeps) {}

  handlers(): RealtimeHostHandlers {
    return {
      onAudio: (pcm) => this.deps.substrate.play(pcm),
    };
  }

  setHost(host: RealtimeHost): void {
    this.currentHost = host;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribers.push(
      this.deps.substrate.onFrame((pcm) => this.currentHost?.sendAudio(pcm)),
      this.deps.substrate.onSpeechStart(() => this.bargeIn()),
    );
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
